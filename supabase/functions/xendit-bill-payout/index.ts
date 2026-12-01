// Bills & Dues payments through Xendit (e.g. rent to the landlord's bank / GCash). Super users only.
//   action 'balance' - available Xendit balance, shown in the Pay dialog
//   action 'send'    - pay one bill period { requestId, billId, dueDate, amount, expenseCategory?, note? }
//                      requestId = a UUID the page makes per payment (the Idempotency-key); sending the same
//                      requestId again only re-sends a row stuck at 'Creating', never pays twice
//   action 'refresh' - re-read every bill payout still waiting on Xendit
//   action 'cancel'  - Stop one payout Xendit hasn't handed to the bank yet { payoutId }
//
// Where the money goes: the bill's Xendit payout account (Bills & Dues > Edit Bill, every change alerted on
// Telegram), copied onto the payout row when it is sent. When Xendit says SUCCEEDED (xendit-webhook - reference
// RSPS-PAY-BILL-... - or 'refresh'), a trigger records the period as paid. sql/supabase_business_bill_xendit_payments.sql
//
// API: v2, or v3 when PortalSettings XENDIT_PAYOUT_API = 'v3' (_shared/xendit-payouts.ts). A re-send always goes
// to the API the row was first sent with.
// Key: "Money-out: Write" - payoutKeyFor in _shared/xendit-keys.ts. Mode: XenditSettings."LiveMode".
// Deploy: npx supabase functions deploy xendit-bill-payout --project-ref hymcmesqgpliyyeghpgq --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';
import { payoutKeyFor, readKeyFor } from '../_shared/xendit-keys.ts';
import {
  cancelPayout, createPayout, findPayoutByReference, getPayout, payoutApiFor, readPayoutApiSetting, recordArgs, storedPayoutApi,
  xenditMessage
} from '../_shared/xendit-payouts.ts';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

async function readBalance(isTest: boolean): Promise<number | null> {
  const key = readKeyFor(isTest);
  if (!key) return null;
  const response = await fetch('https://api.xendit.co/balance?account_type=CASH&currency=PHP', {
    headers: { 'Authorization': 'Basic ' + btoa(key + ':') }
  });
  const body = await response.json().catch(() => null);
  return response.ok && typeof body?.balance === 'number' ? body.balance : null;
}

function peso(n: number) {
  return '₱' + n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function splitEmails(value: unknown): string[] {
  return String(value ?? '').split(/[,;\s]+/).map((e) => e.trim()).filter((e) => e.includes('@'));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405);

  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const body = await req.json().catch(() => null);
  const username = String(body?.username ?? '').trim();
  const password = String(body?.password ?? '');
  const action = String(body?.action ?? '');

  const { data: isAdmin, error: adminError } = await supabase.rpc('is_admin_authorized', { p_username: username, p_password: password });
  if (adminError) {
    console.error('xendit-bill-payout: login check failed', adminError.message);
    return jsonResponse({ error: 'Could not check your login.' }, 500);
  }
  if (!username || !isAdmin) return jsonResponse({ error: 'Only a super user can pay bills through Xendit.' }, 403);

  const { data: modeRows, error: modeError } = await supabase.rpc('_xendit_current_mode', {});
  if (modeError || !modeRows?.[0]) return jsonResponse({ error: 'Could not read the Xendit mode.' }, 500);
  const isTest: boolean = modeRows[0].is_test;

  // ---------------------------------------------------------------- balance
  if (action === 'balance') {
    const balance = await readBalance(isTest);
    return jsonResponse({ isTest, balance, ...(balance === null ? { error: 'Could not read the Xendit balance (the key needs "Balance: Read").' } : {}) });
  }

  // ---------------------------------------------------------------- send
  if (action === 'send') {
    const requestId = String(body?.requestId ?? '');
    const billId = String(body?.billId ?? '');
    const dueDate = String(body?.dueDate ?? '');
    const amount = Math.round(Number(body?.amount) * 100) / 100;
    if (!UUID_RE.test(requestId)) return jsonResponse({ error: 'Missing request id - reload the page and try again.' }, 400);
    if (!UUID_RE.test(billId)) return jsonResponse({ error: 'Pick a bill.' }, 400);
    if (!DATE_RE.test(dueDate)) return jsonResponse({ error: 'Pick the due date this payment is for.' }, 400);

    const key = payoutKeyFor(isTest);
    if (!key) return jsonResponse({ error: `No valid ${isTest ? 'test' : 'live'} Xendit payout key.` }, 500);

    const prep = await supabase.rpc('_bill_payout_prepare', {
      p_request_id: requestId, p_is_test: isTest, p_sent_by: username, p_bill_id: billId, p_due_date: dueDate,
      p_amount: amount, p_expense_category: body?.expenseCategory ?? null, p_note: body?.note ?? null
    });
    if (prep.error) return jsonResponse({ error: prep.error.message }, 400);
    const row = prep.data?.[0];
    if (!row) return jsonResponse({ error: 'Could not prepare the payment - reload the page and try again.' }, 500);
    if (!row.send) {
      return jsonResponse({ isTest, done: true, status: row.status, note: `This payment was already sent (${row.status}) - press Refresh Status to see where it is.` });
    }

    // Enough in Xendit? Only for a new row - a re-send of a 'Creating' row may already have been taken.
    if (row.is_new) {
      const balance = await readBalance(isTest);
      if (balance !== null && balance < Number(row.amount)) {
        await supabase.rpc('_payroll_payout_record', {
          p_payout_id: row.payout_id, p_reference_id: null, p_status: null, p_xendit_id: null, p_failure_code: null,
          p_error: 'Not sent - not enough in the Xendit balance', p_estimated_arrival: null, p_body: null
        });
        return jsonResponse({
          error: `Not enough in Xendit: need ${peso(Number(row.amount))} plus the Xendit fee, available ${peso(balance)}. Wait for sales to settle or top up Xendit, then try again.`
        }, 400);
      }
    }

    const api = await payoutApiFor(supabase, row.payout_id, !!row.is_new, row.channel_code, await readPayoutApiSetting(supabase));
    if (!api) return jsonResponse({ error: 'Could not tell how this payment was first sent - try again in a minute.' }, 502);

    let result;
    try {
      result = await createPayout(key, row.payout_id, {
        api,
        relationship: 'OTHER',
        purpose_code: 'OTHER',
        reference_id: row.reference_id,
        channel_code: row.channel_code,
        account_number: row.account_number,
        account_holder_name: row.account_name,
        amount: Number(row.amount),
        description: row.description,
        receipt_email_to: splitEmails(row.email_to),
        receipt_email_cc: splitEmails(row.email_cc)
      });
    } catch (err) {
      // No answer: stays 'Creating'. Sending again re-uses the same Idempotency-key.
      console.error('xendit-bill-payout: create, no answer', row.payout_id, err);
      return jsonResponse({ error: 'Xendit didn\'t answer. Press Refresh Status, then Send again if it still says Creating - it won\'t pay twice.' }, 502);
    }
    if (result.ok && result.body?.id) {
      await supabase.rpc('_payroll_payout_record', { p_payout_id: row.payout_id, p_reference_id: null, p_error: null, ...recordArgs(result.body) });
      const status = String(result.body.status || '').toUpperCase();
      if (status === 'FAILED') return jsonResponse({ error: `Xendit refused it: ${result.body.failure_code || 'FAILED'}`, done: true }, 400);
      return jsonResponse({ isTest, done: true, status, amount: Number(row.amount) });
    }
    if (result.status >= 500 || result.status === 429 || result.status === 409) {
      // Busy / unsure / same key in flight - leave at 'Creating' for a retry with the same key.
      console.error('xendit-bill-payout: create', result.status, JSON.stringify(result.body));
      return jsonResponse({ error: `${xenditMessage(result)} - press Refresh Status before sending again.` }, 502);
    }
    // Refused (bad account, below the minimum, no permission...): nothing was created - fix it and send again.
    await supabase.rpc('_payroll_payout_record', {
      p_payout_id: row.payout_id, p_reference_id: null, p_status: null, p_xendit_id: null, p_failure_code: null,
      p_error: xenditMessage(result), p_estimated_arrival: null, p_body: result.body
    });
    return jsonResponse({ error: xenditMessage(result), done: true }, 400);
  }

  // ---------------------------------------------------------------- refresh
  if (action === 'refresh') {
    const open = await supabase.rpc('_bill_payouts_open', {});
    if (open.error) return jsonResponse({ error: open.error.message }, 500);
    const rows: any[] = open.data ?? [];
    let updated = 0;
    let waitingSend = 0;
    for (const p of rows) {
      const key = payoutKeyFor(p.is_test);
      if (!key) continue;
      if (!p.xendit_payout_id && (await storedPayoutApi(supabase, p.payout_id)) !== 'v2') {
        // v3 with no Xendit ID can't be looked up by our reference - Send again re-uses the same Idempotency-key,
        // which returns the payout if it was made.
        waitingSend++;
        continue;
      }
      const result = p.xendit_payout_id ? await getPayout(key, p.xendit_payout_id) : await findPayoutByReference(key, p.reference_id);
      if (result.ok && result.body?.id) {
        await supabase.rpc('_payroll_payout_record', { p_payout_id: p.payout_id, p_reference_id: null, p_error: null, ...recordArgs(result.body) });
        updated++;
      } else if (!p.xendit_payout_id && result.ok && !result.body && Number(p.age_seconds) > 600) {
        // Never reached Xendit (10+ minutes, nothing with our reference): free it to send again.
        await supabase.rpc('_payroll_payout_record', {
          p_payout_id: p.payout_id, p_reference_id: null, p_status: null, p_xendit_id: null, p_failure_code: null,
          p_error: 'Not created at Xendit - send again', p_estimated_arrival: null, p_body: null
        });
        updated++;
      }
    }
    return jsonResponse({
      isTest, checked: rows.length, updated,
      ...(waitingSend ? { note: `${waitingSend} payment(s) got no answer from Xendit - press Send again on them (it won't pay twice).` } : {})
    });
  }

  // ---------------------------------------------------------------- cancel (Stop)
  // Xendit decides: our row changes only after Xendit answers CANCELLED. The period stays unpaid, the money goes
  // back to the Xendit balance.
  if (action === 'cancel') {
    const payoutId = String(body?.payoutId ?? '');
    if (!UUID_RE.test(payoutId)) return jsonResponse({ error: 'Pick a payment.' }, 400);
    const { data: row, error: rowError } = await supabase
      .from('XenditPayouts')
      .select('PayoutID, XenditPayoutID, Status, IsTest, Kind')
      .eq('PayoutID', payoutId)
      .maybeSingle();
    if (rowError) return jsonResponse({ error: rowError.message }, 500);
    if (!row || row.Kind !== 'Bill') return jsonResponse({ error: 'Payment not found.' }, 404);
    if (!['ACCEPTED', 'REQUESTED'].includes(row.Status)) {
      return jsonResponse({ error: `This payment is ${row.Status} - nothing in progress at Xendit to stop. Press Refresh Status.` }, 400);
    }
    if (!row.XenditPayoutID) return jsonResponse({ error: 'This payout has no Xendit ID yet - press Refresh Status first.' }, 400);

    const key = payoutKeyFor(row.IsTest);
    if (!key) return jsonResponse({ error: `No valid ${row.IsTest ? 'test' : 'live'} Xendit payout key.` }, 500);

    let result;
    try {
      result = await cancelPayout(key, row.XenditPayoutID);
    } catch (err) {
      console.error('xendit-bill-payout: cancel, no answer', row.XenditPayoutID, err);
      return jsonResponse({ error: 'Xendit didn\'t answer - press Refresh Status, then try again.' }, 502);
    }
    console.log('xendit-bill-payout: cancel', row.XenditPayoutID, result.status, JSON.stringify(result.body));

    if (!(result.ok && String(result.body?.status ?? '').toUpperCase() === 'CANCELLED')) {
      // Refused or unclear: save Xendit's real status, change nothing else.
      const now = await getPayout(key, row.XenditPayoutID).catch(() => null);
      if (now?.ok && now.body?.id) {
        await supabase.rpc('_payroll_payout_record', { p_payout_id: row.PayoutID, p_reference_id: null, p_error: null, ...recordArgs(now.body) });
      }
      const nowStatus = now?.ok ? String(now.body?.status ?? '') : '';
      return jsonResponse({
        error: `Xendit didn't cancel it (${xenditMessage(result)}).${nowStatus ? ` Xendit now shows it as ${nowStatus}.` : ''}`
          + (nowStatus === 'SUCCEEDED' ? ' The money reached the payee.' : ' Ask Xendit support to stop it.')
      }, 400);
    }

    await supabase.rpc('_payroll_payout_record', { p_payout_id: row.PayoutID, p_reference_id: null, p_error: null, ...recordArgs(result.body) });
    return jsonResponse({ done: true, message: `Xendit cancelled the ${row.IsTest ? 'TEST ' : ''}payment - the money goes back to the Xendit balance and the bill period stays unpaid.` });
  }

  return jsonResponse({ error: 'Unknown action.' }, 400);
});
