// Shared AI-bot brain used by BOTH supabase/functions/facebook-messenger-webhook (the real,
// Facebook-facing bot) and supabase/functions/chatbot-sandbox-reply (a portal-only testing
// sandbox - see docs/ai-bot-sandbox.html) - per direct request to let staff test the bot's
// conversational/tool-use logic from the portal while Meta's messaging restriction/app review is
// in progress, without needing a real Facebook conversation.
//
// Everything here is Facebook-agnostic except sendMessengerImage (a plain Graph API call that
// takes its own pageAccessToken/graphVersion - harmless to share since the sandbox simply never
// calls it). executeTool()/runChatbotTurn() take a `simulate` flag: when true (sandbox mode),
// every side-effecting tool (escalate_to_staff, send_item_image, schedule_follow_up,
// schedule_delivery_date) skips its real action (no Telegram ping, no real Messenger send, no
// ChatbotFollowUps/DeliveryStops write) and returns a "SANDBOX MODE" description of what it WOULD
// have done instead - per direct decision, so testers can safely use real order numbers without
// risk of creating bogus data or spamming staff. Read-only tools (search, order status, quotes,
// delivery-scheduling eligibility) behave identically in both modes since there's nothing to fake -
// sandbox testing should see the same real catalog/order data the real bot would.
//
// Keep this file as the single source of truth for the bot's persona/tools/pricing logic - editing
// facebook-messenger-webhook/index.ts's own copy of any of this would silently NOT apply to the
// sandbox (and vice versa).

import { type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import type Anthropic from 'npm:@anthropic-ai/sdk@0.124.0';
import { dateKeyIn, isStoreClosedOn, readStoreClosures } from './bot-schedule.ts';

export const DEFAULT_GRAPH_VERSION = 'v21.0';
export const MAX_TOOL_ITERATIONS = 5;
export const MAX_TOKENS = 2048;

// ============================================================================
// BEGIN: ported verbatim from docs/WebAquariumCalculator/custom-aquarium-calculator.js
// (calculateCustomAquarium + everything it calls, minus the standalone Stand/Filtration/Sticker
// builders and sticker helpers - out of scope for compute_aquarium_quote). Source of truth is
// that file - if its pricing logic changes, re-sync this block so the bot's quotes keep matching
// the website's. buildGlassPriceLookup below was previously a verbatim copy of a real bug in that
// file (read row.uom/row.units, which public_get_glass_pricing() never actually returns, so it
// always fell through to DEFAULT_GLASS_PRICES) - now fixed on both sides at once so they stay
// consistent with each other AND actually honor live Pricing Setup edits.
// ============================================================================

// 19mm (3/4") is only offered on the standalone Sticker calculator's Glass type, not on aquariums.
const DEFAULT_GLASS_PRICES: Record<string, number> = { '3mm': 85, '6mm': 185, '10mm': 290, '12mm': 350, '19mm': 2000 };
const TUBULAR_RETAIL_RATES: Record<string, number> = { '1x1': 46, '1.5x1.5': 52, '2x2': 95 };

function round2(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function roundNearest10(value: number): number {
  return Math.round((Number(value) || 0) / 10) * 10;
}

function ceilNearest10(value: number): number {
  return Math.ceil((Number(value) || 0) / 10) * 10;
}

function normalizeUnit(unit: string): string {
  return String(unit || 'Inches').trim().toLowerCase();
}

function toInches(value: number | string, unit: string): number {
  const numeric = Number(value) || 0;
  switch (normalizeUnit(unit)) {
    case 'cm':
      return numeric / 2.54;
    case 'mm':
      return numeric / 25.4;
    case 'ft':
    case 'feet':
    case 'foot':
      return numeric * 12;
    default:
      return numeric;
  }
}

function cubicInchesToGallons(cubicInches: number): number {
  return cubicInches / 231;
}

function inchesToFeet(inches: number): number {
  return (Number(inches) || 0) / 12;
}

function getGlassAreaSqFt(lengthInches: number, widthInches: number, heightInches: number): number {
  const areaSqInches = 2 * (lengthInches * heightInches) + 2 * (widthInches * heightInches) + lengthInches * widthInches;
  return areaSqInches / 144;
}

function normalizeGlass(glass: string): string {
  let text = String(glass || '6mm').trim().toLowerCase();
  if (!text.endsWith('mm')) {
    text += 'mm';
  }
  return text;
}

function extractGlassMm(glass: string): number {
  const match = String(glass || '').match(/(\d+)/);
  return match ? Number(match[1]) : 0;
}

function normalizeTubular(tubular: string): string {
  const text = String(tubular || '1x1').trim().toLowerCase().replace(/\s+/g, '');
  if (text === '1x1') return '1x1';
  if (text === '1.5x1.5' || text === '11/2x11/2' || text === '1 1/2 x 1 1/2') return '1.5x1.5';
  if (text === '2x2') return '2x2';
  return '1x1';
}

function getStandHeightInches(layers: number, tubular: string): number {
  const layerCount = Math.max(2, Math.round(Number(layers) || 2));
  const normalizedTubular = normalizeTubular(tubular);
  const baseHeightInches = normalizedTubular === '1x1' ? 30 : 36;
  const incrementHeightInches = normalizedTubular === '1x1' ? 16 : 24;
  return baseHeightInches + (layerCount - 2) * incrementHeightInches;
}

interface TubularSafetyResult {
  tubular: string;
  notice: { title: string; message: string; updatedTubular: string } | null;
}

// Checks the mandatory 2x2 conditions (glass thickness, then length+width) BEFORE the softer
// "starting tubular is 1x1 and length > 30" upgrade - each rule below used to "return" immediately,
// so a stand starting at the default 1x1 tubular could match the softer 30" rule and get back
// 1.5x1.5 before ever reaching the mandatory checks, understating what a 49"+ x 18"+ (or 10mm+
// glass) stand structurally requires. Checking strictest-first means the answer no longer depends
// on what tubular the caller happened to start from. Mirrors the fix in
// docs/WebAquariumCalculator/custom-aquarium-calculator.js - keep both in sync.
function enforceStandTubularSafety(lengthInches: number, widthInches: number, glassThickness: string, tubular: string): TubularSafetyResult {
  const normalizedTubular = normalizeTubular(tubular);
  const glassMm = extractGlassMm(glassThickness);

  if (glassMm >= 10 && normalizedTubular !== '2x2') {
    return {
      tubular: '2x2',
      notice: {
        title: 'Stand Rule',
        message: 'For 10mm and above aquariums, the stand tubular must be 2x2. Tubular has been updated to 2x2.',
        updatedTubular: '2x2'
      }
    };
  }

  if (lengthInches >= 49 && widthInches >= 18 && normalizedTubular !== '2x2') {
    return {
      tubular: '2x2',
      notice: {
        title: 'Tubular size adjusted',
        message: 'Length > 50 in and Width > 18 in - tubular set to 2 x 2 (mandatory).',
        updatedTubular: '2x2'
      }
    };
  }

  if (normalizedTubular === '1x1' && lengthInches > 30) {
    return {
      tubular: '1.5x1.5',
      notice: {
        title: 'Tubular size adjusted',
        message: 'Length is greater than 30 inches - switching tubular to 1 1/2 x 1 1/2 for safety.',
        updatedTubular: '1.5x1.5'
      }
    };
  }

  return { tubular: normalizedTubular, notice: null };
}

function buildTubularPriceLookup(rows: Array<Record<string, unknown>> | null | undefined): Record<string, number> {
  const lookup: Record<string, number> = Object.assign({}, TUBULAR_RETAIL_RATES);
  const items = Array.isArray(rows) ? rows : [];

  for (const row of items) {
    const size = normalizeTubular(String((row as any).tubularSize ?? (row as any).tubular_size ?? (row as any).TubularSize ?? '1x1'));
    const price = Number((row as any).pricePerFt ?? (row as any).price_per_ft ?? (row as any).PricePerFt ?? 0);
    if (price > 0) {
      lookup[size] = price;
    }
  }

  return lookup;
}

interface StandComputeResult {
  price: number;
  breakdown: string;
  totalFeetConsumed: number;
}

// Optional extra braces inside every layer's frame (2026-12-09) - whole number, 0-10.
// Hand-ported from custom-aquarium-calculator.js's normalizeExtraBraces.
function normalizeExtraBraces(value: unknown): number {
  return Math.min(10, Math.max(0, Math.round(Number(value) || 0)));
}

function computeStandRetailPrice(
  lengthFeet: number,
  widthFeet: number,
  heightFeet: number,
  layers: number,
  tubular: string,
  stainless: boolean,
  sumpWidthFeet: number,
  tubularRatesLookup: Record<string, number>,
  extraVerticalBraces = 0,
  horizontalBraces = 0
): StandComputeResult {
  const layerCount = Math.max(2, Math.round(Number(layers) || 2));
  const perimeterPerLayerFeet = 2 * (lengthFeet + widthFeet);
  const totalPerimeterFeet = perimeterPerLayerFeet * layerCount;
  const uprightsFeet = 4 * heightFeet;
  // Vertical (front-to-back) braces: 1 per 3ft of length + any extra; horizontal (left-to-right)
  // braces run the full length. Every layer gets the same set.
  const bracesPerFrame = Math.ceil(lengthFeet / 3) + normalizeExtraBraces(extraVerticalBraces);
  const braceLengthPerFrameFeet = (bracesPerFrame * widthFeet) + (normalizeExtraBraces(horizontalBraces) * lengthFeet);
  const totalBraceLengthFeet = braceLengthPerFrameFeet * layerCount;
  const subtotalFeet = totalPerimeterFeet + uprightsFeet + totalBraceLengthFeet;
  const adjustedFeet = subtotalFeet * 1.22;
  const tubularRates = tubularRatesLookup || TUBULAR_RETAIL_RATES;
  let ratePerFoot = Number(tubularRates[normalizeTubular(tubular)]) || tubularRates['1x1'] || TUBULAR_RETAIL_RATES['1x1'];

  if (stainless) {
    ratePerFoot *= 3;
  }

  let retailPrice = adjustedFeet * ratePerFoot;
  let totalAdjustedFeet = adjustedFeet;

  if (sumpWidthFeet > 0) {
    const sumpPerimeterFeet = 2 * (lengthFeet + sumpWidthFeet);
    const sumpSupportsFeet = 2 * heightFeet;
    const sumpBracesPerFrame = Math.ceil(lengthFeet / 3);
    const sumpBraceFeet = sumpBracesPerFrame * sumpWidthFeet;
    const sumpSubtotalFeet = sumpPerimeterFeet + sumpSupportsFeet + sumpBraceFeet;
    const sumpCost = sumpSubtotalFeet * ratePerFoot;

    totalAdjustedFeet += sumpSubtotalFeet;
    retailPrice += sumpCost;
  }

  return {
    price: round2(retailPrice),
    breakdown: '',
    totalFeetConsumed: round2(totalAdjustedFeet)
  };
}

interface StandOptions {
  enabled?: boolean;
  layers?: number;
  extraVerticalBraces?: number;
  horizontalBraces?: number;
  tubular?: string;
  stainless?: boolean;
  cabinet?: boolean;
  cabinetDoors?: number;
  cabinetType?: string;
  canopy?: boolean;
  canopyHeight?: number;
  sumpHolder?: boolean;
  sumpWidth?: number;
  unit?: string;
}

interface StandCalculation {
  enabled: true;
  price: number;
  breakdown: string;
  totalFeetConsumed: number;
  layers: number;
  extraVerticalBraces: number;
  horizontalBraces: number;
  tubular: string;
  stainless: boolean;
  cabinet: boolean;
  cabinetDoors: number;
  cabinetPrice: number;
  cabinetType: string;
  canopy: boolean;
  canopyHeightInches: number;
  canopyPrice: number;
  framePrice: number;
  sumpHolder: boolean;
  sumpWidth: number;
  unit: string;
  heightInches: number;
  notice: TubularSafetyResult['notice'];
}

// Hand-ported copy of the Cabinet/Canopy pricing in docs/WebAquariumCalculator/custom-aquarium-calculator.js
// (getDefaultCabinetDoors/computePlywoodPanels/calculateStandPlywood) - keep both in sync. 18mm laminated
// plywood, priced per sq ft: area x (sheet / 32) x (1 + waste %) x markup, min 'Plywood Minimum', + door hardware.
const PLYWOOD_SHEET_SQFT = 32;
const STAND_FOOTING_INCHES = 3;
const DEFAULT_CANOPY_HEIGHT_INCHES = 6;

function getDefaultCabinetDoors(lengthInches: number): number {
  return 2 * Math.max(1, Math.round((Number(lengthInches) || 0) / 36));
}

// Cabinet Type -> its Pricing Setup keys (copy of CABINET_MATERIALS in custom-aquarium-calculator.js).
// Applies to the canopy too.
interface CabinetMaterial { label: string; sheet: string; waste: string; markup: string; canopyMarkup: string; minimum: string; hardware: string }
const CABINET_MATERIALS: Record<string, CabinetMaterial> = {
  'Laminated Plywood': {
    label: '18mm laminated plywood', sheet: 'Plywood Sheet 18mm', waste: 'Plywood Waste %', markup: 'Plywood Markup',
    canopyMarkup: 'Canopy Markup', minimum: 'Plywood Minimum', hardware: 'Door Hardware per sq ft'
  },
  Aluminum: {
    label: '4mm aluminum ACP', sheet: 'Aluminum ACP Sheet 4mm', waste: 'Aluminum Waste %', markup: 'Aluminum Markup',
    canopyMarkup: 'Aluminum Canopy Markup', minimum: 'Aluminum Minimum', hardware: 'Aluminum Door Hardware per sq ft'
  }
};

function computePlywoodPanels(title: string, panels: Array<[string, number, number]>, extraPrices: Record<string, number>, doorCount: number, material: CabinetMaterial) {
  const sheetPrice = Number(extraPrices[material.sheet]);
  const wastePct = Number(extraPrices[material.waste]);
  const markup = Number(extraPrices[title === 'Canopy' ? material.canopyMarkup : material.markup]);
  const minimum = Number(extraPrices[material.minimum]);
  const hardwarePerSqFt = Number(extraPrices[material.hardware]) || 0;
  // Doors are the front panel (panels[0]) - hardware scales with its area, not the door count.
  const doorAreaSqFt = doorCount > 0 ? (panels[0][1] * panels[0][2]) / 144 : 0;
  const ratePerSqFt = (sheetPrice / PLYWOOD_SHEET_SQFT) * (1 + wastePct / 100) * markup;
  let areaSqFt = 0;
  const breakdown = [title + ' (' + material.label + '):'];
  for (const [label, w, h] of panels) {
    const panelSqFt = (w * h) / 144;
    areaSqFt += panelSqFt;
    breakdown.push(`${label}: ${round2(w)}" x ${round2(h)}" = ${panelSqFt.toFixed(2)} sq ft`);
  }
  const areaPrice = areaSqFt * ratePerSqFt;
  const hardware = doorAreaSqFt * hardwarePerSqFt;
  const price = round2(Math.max(minimum, areaPrice) + hardware);
  breakdown.push(`Total area: ${areaSqFt.toFixed(2)} sq ft at ${ratePerSqFt.toFixed(2)} per sq ft = ${areaPrice.toFixed(2)}${areaPrice < minimum ? ` -> minimum ${minimum.toFixed(2)}` : ''}`);
  if (hardware > 0) breakdown.push(`Door hardware (${doorCount} doors): ${doorAreaSqFt.toFixed(2)} sq ft x ${hardwarePerSqFt} = ${hardware.toFixed(2)}`);
  breakdown.push(`${title} price = ${price.toFixed(2)}`);
  return { areaSqFt: round2(areaSqFt), price, breakdown: breakdown.join('\n') };
}

// Cabinet = front (doors) + back + 2 sides over the stand frame height (minus footing);
// Canopy = front + back + 2 sides at canopy height + top. A sump-holder section is never enclosed.
function calculateStandPlywood(
  lengthInches: number,
  widthInches: number,
  standHeightInches: number,
  stand: StandOptions,
  unit: string,
  extraPricingSetupRows: Array<Record<string, unknown>> | undefined
) {
  const extraPrices = buildExtraPriceLookup(extraPricingSetupRows);
  const cabinetType = CABINET_MATERIALS[stand.cabinetType || ''] ? (stand.cabinetType as string) : 'Laminated Plywood';
  const material = CABINET_MATERIALS[cabinetType];
  const result = { cabinetType, cabinetPrice: 0, canopyPrice: 0, cabinetDoors: 0, canopyHeightInches: 0, breakdown: [] as string[] };

  if (stand.cabinet) {
    const cabinetHeight = Math.max(0, standHeightInches - STAND_FOOTING_INCHES);
    const doors = Math.round(Number(stand.cabinetDoors)) > 0 ? Math.round(Number(stand.cabinetDoors)) : getDefaultCabinetDoors(lengthInches);
    const cabinet = computePlywoodPanels('Cabinet', [
      [`Front (${doors} doors)`, lengthInches, cabinetHeight],
      ['Back', lengthInches, cabinetHeight],
      ['Left side', widthInches, cabinetHeight],
      ['Right side', widthInches, cabinetHeight]
    ], extraPrices, doors, material);
    result.cabinetPrice = cabinet.price;
    result.cabinetDoors = doors;
    result.breakdown.push(cabinet.breakdown);
  }

  if (stand.canopy) {
    const canopyHeight = Number(stand.canopyHeight) > 0 ? toInches(Number(stand.canopyHeight), unit) : DEFAULT_CANOPY_HEIGHT_INCHES;
    const canopy = computePlywoodPanels('Canopy', [
      ['Front', lengthInches, canopyHeight],
      ['Back', lengthInches, canopyHeight],
      ['Left side', widthInches, canopyHeight],
      ['Right side', widthInches, canopyHeight],
      ['Top', lengthInches, widthInches]
    ], extraPrices, 0, material);
    result.canopyPrice = canopy.price;
    result.canopyHeightInches = round2(canopyHeight);
    result.breakdown.push(canopy.breakdown);
  }

  return result;
}

function calculateStand(
  lengthInches: number,
  widthInches: number,
  glassThickness: string,
  standOptions: StandOptions | undefined,
  defaultUnit: string,
  tubularPricingSetupRows: Array<Record<string, unknown>> | undefined,
  extraPricingSetupRows?: Array<Record<string, unknown>>
): StandCalculation | null {
  const stand = standOptions || {};
  if (!stand.enabled) {
    return null;
  }

  const layers = Math.max(2, Math.round(Number(stand.layers) || 2));
  const extraVerticalBraces = normalizeExtraBraces(stand.extraVerticalBraces);
  const horizontalBraces = normalizeExtraBraces(stand.horizontalBraces);
  const tubularSafety = enforceStandTubularSafety(lengthInches, widthInches, glassThickness, stand.tubular || '1x1');
  const tubular = tubularSafety.tubular;
  const standHeightInches = getStandHeightInches(layers, tubular);
  const stainless = Boolean(stand.stainless);
  const cabinet = Boolean(stand.cabinet);
  const sumpHolder = Boolean(stand.sumpHolder);
  const standUnit = stand.unit || defaultUnit || 'Inches';
  const sumpWidthInches = sumpHolder ? toInches(stand.sumpWidth || 0, standUnit) : 0;
  const computed = computeStandRetailPrice(
    inchesToFeet(lengthInches),
    inchesToFeet(widthInches),
    inchesToFeet(standHeightInches),
    layers,
    tubular,
    stainless,
    inchesToFeet(sumpWidthInches),
    buildTubularPriceLookup(tubularPricingSetupRows),
    extraVerticalBraces,
    horizontalBraces
  );
  const plywood = calculateStandPlywood(lengthInches, widthInches, standHeightInches, stand, standUnit, extraPricingSetupRows);

  return {
    enabled: true,
    price: round2(computed.price + plywood.cabinetPrice + plywood.canopyPrice),
    framePrice: computed.price,
    breakdown: [computed.breakdown].concat(plywood.breakdown).join('\n\n'),
    totalFeetConsumed: computed.totalFeetConsumed,
    layers,
    extraVerticalBraces,
    horizontalBraces,
    tubular,
    stainless,
    cabinet,
    cabinetDoors: plywood.cabinetDoors,
    cabinetType: plywood.cabinetType,
    cabinetPrice: plywood.cabinetPrice,
    canopy: Boolean(stand.canopy),
    canopyHeightInches: plywood.canopyHeightInches,
    canopyPrice: plywood.canopyPrice,
    sumpHolder,
    sumpWidth: round2(sumpWidthInches),
    unit: standUnit,
    heightInches: round2(standHeightInches),
    notice: tubularSafety.notice
  };
}

function buildGlassPriceLookup(rows: Array<Record<string, unknown>> | null | undefined, _preferredUom: string): Record<string, number> {
  const lookup: Record<string, number> = Object.assign({}, DEFAULT_GLASS_PRICES);
  const items = Array.isArray(rows) ? rows : [];

  for (const row of items) {
    const units = String((row as any).thickness ?? (row as any).Thickness ?? '').trim();
    const price = Number((row as any).price_per_sqft ?? (row as any).pricePerSqFt ?? (row as any).PricePerSqFt ?? 0);
    if (!units || !(price > 0)) {
      continue;
    }

    lookup[normalizeGlass(units)] = price;
  }

  return lookup;
}

interface GlassSafetyResult {
  isSafe: boolean;
  message: string;
  autoChangeTo: string | null;
}

// Hand-ported copy of getMinimumGlassForSize in docs/WebAquariumCalculator/custom-aquarium-calculator.js
// (shop standard, 2026-10-02) - keep both in sync. Height/length based; non-rimless = braced.
function getMinimumGlassForSize(
  lengthInches: number,
  widthInches: number,
  heightInches: number,
  isRimless: boolean
): { glass: string; reason: string } {
  const gallons = cubicInchesToGallons(lengthInches * widthInches * heightInches);

  if (heightInches >= 48) {
    return { glass: '19mm', reason: 'Height is 4 feet (48 inches) or more. 19mm (3/4") glass is required.' };
  }
  // 10mm max: 24" tall, 24" wide, 72" long, 180 gallons. Anything over 72" long is 12mm minimum.
  if (heightInches > 24 || widthInches > 24 || lengthInches > 72 || gallons > 180) {
    return { glass: '12mm', reason: 'Tank is over 24" tall, over 24" wide, over 72" long or over 180 gallons, so 12mm glass is required.' };
  }
  if (isRimless) {
    // Rimless 6mm max: 15" tall, 20" wide, 48" long, under 30 gallons.
    if (heightInches > 15 || widthInches > 20 || lengthInches > 48 || gallons >= 30) {
      return { glass: '10mm', reason: 'Rimless tanks over 15" tall, over 20" wide, over 48" long or 30 gallons and up need 10mm glass.' };
    }
  } else if (heightInches > 20 || widthInches > 20 || (heightInches > 18 && lengthInches > 60)) {
    // Braced 6mm max: 20" tall and 20" wide; up to 72" long at 18" tall or less, 60" long above 18".
    return { glass: '10mm', reason: 'Tank is over 20" tall or wide, or over 18" tall and longer than 60", so 10mm glass is required.' };
  }
  // 3mm max: 24" long, and 15 gallons once any side is over 12".
  if (lengthInches > 24 || (gallons > 15 && (widthInches > 12 || heightInches > 12))) {
    return { glass: '6mm', reason: 'Tank is over 24" long or over 15 gallons, so 6mm glass is required.' };
  }
  if (isRimless && gallons >= 10) {
    return { glass: '6mm', reason: 'Rimless tanks of 10 gallons and up need 6mm glass.' };
  }
  return { glass: '3mm', reason: '' };
}

function validateGlassSafety(
  lengthInches: number,
  widthInches: number,
  heightInches: number,
  glassThickness: string,
  isTempered: boolean,
  isRimless: boolean
): GlassSafetyResult {
  const glassMm = extractGlassMm(normalizeGlass(glassThickness));
  const minimum = getMinimumGlassForSize(lengthInches, widthInches, heightInches, isRimless);

  if (glassMm < extractGlassMm(minimum.glass)) {
    return { isSafe: false, message: `${minimum.reason} Auto-upgrading glass to ${minimum.glass}.`, autoChangeTo: minimum.glass };
  }

  if ((widthInches >= 36 || heightInches >= 36) && !isTempered) {
    return { isSafe: false, message: 'Width or height is 36 inches or more. Tempered glass is mandatory for this custom aquarium.', autoChangeTo: null };
  }

  return { isSafe: true, message: 'OK', autoChangeTo: null };
}

function getRequiredGlassFromMessage(message: string): string | null {
  const text = String(message || '').toLowerCase();
  if (text.indexOf('19mm') >= 0) return '19mm';
  if (text.indexOf('12mm') >= 0) return '12mm';
  if (text.indexOf('10mm') >= 0) return '10mm';
  if (text.indexOf('6mm') >= 0) return '6mm';
  if (text.indexOf('3mm') >= 0) return '3mm';
  return null;
}

type PanelGlassChoice = { tempered?: boolean; lowIron?: boolean };

interface AquariumQuoteInput {
  unit?: string;
  option?: string;
  glassThickness?: string;
  temperedGlass?: boolean;
  lowIron?: boolean;
  panelGlass?: Record<string, PanelGlassChoice>;
  aio?: boolean;
  rimless?: boolean;
  highStrip?: boolean;
  aquascapeService?: boolean;
  enclosure?: boolean;
  turtleTank?: boolean;
  stand?: StandOptions;
  filtrationSump?: {
    enabled?: boolean;
    type?: string;
    length?: number;
    width?: number;
    height?: number;
    unit?: string;
    glassThickness?: string;
    filterMedias?: boolean;
    piping?: boolean;
    pipingSeparateDrain?: boolean;
    overflowBox?: boolean;
    allumTopCover?: boolean;
    lightPrice?: number;
    pumpPrice?: number;
    dividerCount?: number;
  };
  length: number;
  width: number;
  height: number;
  holeCount?: number;
  dividerCount?: number;
  stickerBackground?: { enabled?: boolean; allSides?: boolean; type?: string };
  stickerBottom?: { enabled?: boolean; type?: string };
  stickerPricingSetupRows?: Array<Record<string, unknown>>;
  glassPricingSetupRows?: Array<Record<string, unknown>>;
  glassPricingUom?: string;
  tubularPricingSetupRows?: Array<Record<string, unknown>>;
  extraPricingSetupRows?: Array<Record<string, unknown>>;
}

// Mirrors docs/WebAquariumCalculator/custom-aquarium-calculator.js's DEFAULT_EXTRA_PRICES/
// buildExtraPriceLookup - last-resort fallback only, live values come from
// public.AquariumExtraPricingSetup (supabase_aquarium_extra_pricing.sql).
const DEFAULT_EXTRA_PRICES: Record<string, number> = {
  Hole: 150,
  // Live value = item A-070's own Price (supabase_piping_separate_drain_price.sql).
  'Piping Separate Drain': 790,
  'Plywood Sheet 18mm': 3900,
  'Plywood Waste %': 15,
  'Plywood Markup': 1.6,
  'Canopy Markup': 1.3,
  'Plywood Minimum': 2200,
  'Door Hardware per sq ft': 60,
  'Aluminum ACP Sheet 4mm': 7000,
  'Aluminum Waste %': 10,
  'Aluminum Markup': 1.8,
  'Aluminum Canopy Markup': 1.5,
  'Aluminum Minimum': 3000,
  'Aluminum Door Hardware per sq ft': 60,
  // Flat calculator prices, editable on Pricing Setup and raised by the Price Increase page.
  'Small 6mm Glass per sq ft': 117,
  '12mm Surcharge 170+ gal per sq ft': 110,
  '12mm Surcharge 300+ gal per sq ft': 145,
  'High Strip per ft': 90,
  'Filter Media per kg': 300,
  'Overflow Box': 1900,
  'Overhead Piping Set': 540,
  'Undersump Piping Set': 2500,
  'Aquascape per gallon': 210,
  'Sump Divider Markup': 1.2
};

// custom-aquarium-calculator.js's getSumpDividers, full-height dividers only.
function getSumpDividerPrice(dividerCount: unknown, sumpWidthInches: number, sumpHeightInches: number, glassPricePerSqFt: number, extraPrices: Record<string, number>): number {
  const count = Math.max(0, Math.round(Number(dividerCount) || 0));
  return round2(count * ((sumpWidthInches * sumpHeightInches) / 144) * glassPricePerSqFt * extraPrices['Sump Divider Markup']);
}

// custom-aquarium-calculator.js's findReadyMadePrice: exact-size match to an active ready-made aquarium.
function findReadyMadePrice(extraPrices: Record<string, number>, lengthInches: number, widthInches: number, heightInches: number, glass: string, isAio: boolean, isTempered: boolean): number | null {
  const round1 = (value: number) => Math.round(value * 10) / 10;
  const key = `ReadyMade|${round1(Math.max(lengthInches, widthInches))}x${round1(Math.min(lengthInches, widthInches))}x${round1(heightInches)}|${extractGlassMm(glass)}|${isAio ? 1 : 0}|${isTempered ? 1 : 0}`;
  const price = Number(extraPrices[key]);
  return price > 0 ? price : null;
}

function buildExtraPriceLookup(rows: Array<Record<string, unknown>> | undefined): Record<string, number> {
  const lookup: Record<string, number> = { ...DEFAULT_EXTRA_PRICES };
  for (const row of rows ?? []) {
    const key = String((row as Record<string, unknown>).feature_key ?? (row as Record<string, unknown>).FeatureKey ?? '').trim();
    const price = Number((row as Record<string, unknown>).price ?? (row as Record<string, unknown>).Price ?? 0);
    if (!key || !(price >= 0)) continue;
    lookup[key] = price;
  }
  return lookup;
}

// custom-aquarium-calculator.js's calculateStickerPrice/getStickerRate (aquarium background/bottom
// stickers). Rates come from StickerPricingSetup via buildStickerPriceLookup (defined further down).
function calculateAquariumStickerPrice(panelLengthInches: number, panelWidthInches: number, pricePerSqFt: number): number {
  if (panelLengthInches <= 0 || panelWidthInches <= 0 || pricePerSqFt <= 0) return 0;
  return ceilNearest10((panelLengthInches / 12) * (panelWidthInches / 12) * pricePerSqFt);
}

function getAquariumStickerRate(stickerType: string | undefined, rows: Array<Record<string, unknown>> | undefined): number {
  const flat = buildStickerPriceLookup(rows).flat;
  return String(stickerType || 'plain').trim().toLowerCase() === 'tiles'
    ? Number(flat['Tiles Sticker']) || 0
    : Number(flat['Plain Sticker']) || 0;
}

// Per-panel glass upgrades - hand-ported from custom-aquarium-calculator.js.
const GLASS_PANELS = [
  { key: 'front', label: 'Front' },
  { key: 'back', label: 'Back' },
  { key: 'left', label: 'Left' },
  { key: 'right', label: 'Right' },
  { key: 'bottom', label: 'Bottom' }
];

function getPanelAreaSqFt(key: string, lengthInches: number, widthInches: number, heightInches: number): number {
  if (key === 'bottom') return (lengthInches * widthInches) / 144;
  if (key === 'left' || key === 'right') return (widthInches * heightInches) / 144;
  return (lengthInches * heightInches) / 144;
}

function getPanelGlassUpgrades(panelGlass: Record<string, PanelGlassChoice> | undefined, isTempered: boolean, isLowIron: boolean) {
  if (isLowIron) return [];
  return GLASS_PANELS.map((panel) => {
    const choice = (panelGlass || {})[panel.key] || {};
    return { key: panel.key, label: panel.label, tempered: Boolean(choice.tempered) && !isTempered, lowIron: Boolean(choice.lowIron) };
  }).filter((panel) => panel.tempered || panel.lowIron);
}

function describePanelGlass(upgrades: Array<{ label: string; tempered: boolean; lowIron: boolean }>): string {
  return upgrades.map((panel) => `${panel.label}: ${[panel.tempered ? 'Tempered' : '', panel.lowIron ? 'Low Iron' : ''].filter(Boolean).join(' + ')}`).join(', ');
}

function calculateCustomAquarium(input: AquariumQuoteInput): Record<string, unknown> {
  const options = input || ({} as AquariumQuoteInput);
  const unit = options.unit || 'Inches';
  const optionType = String(options.option || 'Aquarium only');
  const requestedGlass = normalizeGlass(options.glassThickness || '6mm');
  const requestedTempered = Boolean(options.temperedGlass);
  let glass = requestedGlass;
  let isTempered = requestedTempered;
  const isLowIron = Boolean(options.lowIron);
  const isAio = Boolean(options.aio);
  const isRimless = Boolean(options.rimless);
  const hasHighStrip = Boolean(options.highStrip);
  const hasAquascapeService = Boolean(options.aquascapeService);
  const hasEnclosure = Boolean(options.enclosure);
  // Turtle tank (water + basking platform): priced the same as Enclosure for now (x2.1 below).
  const hasTurtleTank = Boolean(options.turtleTank);
  const hasStand = Boolean(options.stand && options.stand.enabled);
  const hasFiltrationSump = Boolean((options.filtrationSump && options.filtrationSump.enabled) || optionType.toLowerCase() === 'complete setup');
  const holeCount = Math.max(0, Math.round(Number(options.holeCount) || 0));
  const dividerCount = Math.max(0, Math.round(Number(options.dividerCount) || 0));
  const lengthInches = toInches(options.length, unit);
  const widthInches = toInches(options.width, unit);
  const heightInches = toInches(options.height, unit);
  let safetyNotice: { title: string; message: string; updatedGlassThickness: string } | null = null;

  if (!(lengthInches > 0) || !(widthInches > 0) || !(heightInches > 0)) {
    return { ok: false, error: 'Please enter valid positive dimensions.', autoChangeTo: null };
  }

  if (isLowIron) {
    isTempered = true;
  }
  if ((widthInches >= 36 || heightInches >= 36) && !isTempered) {
    isTempered = true;
  }
  if (isAio && hasFiltrationSump) {
    return { ok: false, error: 'AIO cannot be combined with filtration sump.', autoChangeTo: null };
  }
  if (isAio && hasEnclosure) {
    return { ok: false, error: 'AIO and enclosure cannot both be selected.', autoChangeTo: null };
  }
  if (hasFiltrationSump && hasEnclosure) {
    return { ok: false, error: 'Enclosure cannot be selected when filtration sump is enabled.', autoChangeTo: null };
  }
  if (hasTurtleTank && hasEnclosure) {
    return { ok: false, error: 'Turtle tank and enclosure cannot both be selected.', autoChangeTo: null };
  }
  if (isAio && extractGlassMm(glass) === 3) {
    glass = '6mm';
  }
  if (isLowIron && isTempered && extractGlassMm(glass) < 10) {
    glass = '10mm';
  }
  // A Low Iron Tempered panel needs the same 10mm, and a tank is one thickness.
  const panelNeeds10mm = getPanelGlassUpgrades(options.panelGlass, isTempered, isLowIron).some((panel) => panel.lowIron && (panel.tempered || isTempered));
  if (panelNeeds10mm && extractGlassMm(glass) < 10) {
    glass = '10mm';
  }

  let safety = validateGlassSafety(lengthInches, widthInches, heightInches, glass, isTempered, isRimless);
  if (safety.autoChangeTo) {
    safetyNotice = { title: 'Glass Auto-upgrade', message: safety.message, updatedGlassThickness: safety.autoChangeTo };
    glass = safety.autoChangeTo;
    safety = validateGlassSafety(lengthInches, widthInches, heightInches, glass, isTempered, isRimless);
  }

  if (!safety.isSafe) {
    const requiredGlass = getRequiredGlassFromMessage(safety.message);
    if (requiredGlass && requiredGlass !== glass) {
      const originalSafetyMessage = safety.message;
      glass = requiredGlass;
      if (String(safety.message || '').toLowerCase().indexOf('tempered 12mm') >= 0) {
        isTempered = true;
      }
      safetyNotice = { title: 'Glass Auto-upgrade', message: originalSafetyMessage + '\n\nGlass thickness has been updated to ' + requiredGlass + '.', updatedGlassThickness: requiredGlass };
      safety = validateGlassSafety(lengthInches, widthInches, heightInches, glass, isTempered, isRimless);
    }
  }

  if (!safety.isSafe) {
    return {
      ok: false,
      error: safety.message,
      autoChangeTo: safety.autoChangeTo || getRequiredGlassFromMessage(safety.message) || null,
      requested: { glassThickness: requestedGlass, temperedGlass: requestedTempered },
      normalized: { glassThickness: glass, temperedGlass: isTempered },
      safetyNotice
    };
  }

  const gallons = cubicInchesToGallons(lengthInches * widthInches * heightInches);
  const glassPrices = Object.assign({}, buildGlassPriceLookup(options.glassPricingSetupRows, options.glassPricingUom || 'MM'));
  const basePricePerSqFt = Number(glassPrices[glass]) || 100;
  let finalPricePerSqFt = basePricePerSqFt;
  const glassAreaSqFt = getGlassAreaSqFt(lengthInches, widthInches, heightInches);
  const standCalculation = calculateStand(lengthInches, widthInches, glass, options.stand, unit, options.tubularPricingSetupRows, options.extraPricingSetupRows);
  const extraPrices = buildExtraPriceLookup(options.extraPricingSetupRows);
  const holePricePerHole = Number(extraPrices.Hole) || DEFAULT_EXTRA_PRICES.Hole;
  const components: Record<string, number> = {
    glass: 0,
    highStrip: 0,
    sumpGlass: 0,
    sumpDividers: 0,
    filterMedia: 0,
    overflowBox: 0,
    light: 0,
    pump: 0,
    piping: 0,
    allumTopCover: 0,
    aquascapeService: 0,
    holes: 0,
    divider: 0,
    stickerBackground: 0,
    stickerBottom: 0,
    stand: standCalculation ? Number(standCalculation.price) || 0 : 0
  };

  if (gallons < 90 && glass === '6mm') {
    finalPricePerSqFt = extraPrices['Small 6mm Glass per sq ft'];
  } else if (gallons >= 300 && glass === '12mm') {
    finalPricePerSqFt += extraPrices['12mm Surcharge 300+ gal per sq ft'];
  } else if (gallons >= 170 && glass === '12mm') {
    finalPricePerSqFt += extraPrices['12mm Surcharge 170+ gal per sq ft'];
  }

  if (isTempered) {
    finalPricePerSqFt *= 2;
  }

  let calculatedPrice = glassAreaSqFt * finalPricePerSqFt;

  // Same multipliers as the whole-tank options (Tempered x2, Low Iron x1.9), on that panel's area only.
  const panelUpgrades = getPanelGlassUpgrades(options.panelGlass, isTempered, isLowIron);
  for (const panel of panelUpgrades) {
    const panelMultiplier = (panel.tempered ? 2 : 1) * (panel.lowIron ? 1.9 : 1);
    calculatedPrice += getPanelAreaSqFt(panel.key, lengthInches, widthInches, heightInches) * finalPricePerSqFt * (panelMultiplier - 1);
  }
  components.glass = round2(calculatedPrice);

  // A ready-made match replaces the glass price and is added after the multipliers and round-to-10 below.
  // Low iron, enclosure, turtle tank and the old sump option multiply the whole build, and a mixed-glass tank is no longer the ready-made tank, so they keep the calculator price.
  const lowerOptionType = optionType.toLowerCase();
  const readyMadePrice = (isLowIron || panelUpgrades.length > 0 || hasEnclosure || hasTurtleTank ||
    lowerOptionType === 'undersump' || lowerOptionType === 'overheadsump' || lowerOptionType === 'overhead sump')
    ? null
    : findReadyMadePrice(extraPrices, lengthInches, widthInches, heightInches, glass, isAio, isTempered);
  if (readyMadePrice != null) {
    components.glass = readyMadePrice;
    calculatedPrice = 0;
  }

  if (hasHighStrip) {
    const highStripLinearFeet = ((lengthInches + widthInches) * 2) / 12;
    components.highStrip = round2(highStripLinearFeet * extraPrices['High Strip per ft']);
    calculatedPrice += components.highStrip;
  }

  // Filtration sump - same as custom-aquarium-calculator.js: glass/media/overflow/light/pump go in
  // BEFORE the multipliers and the round-to-10, piping and the Allum top cover after.
  let normalizedSump: Record<string, unknown> | null = null;
  if (hasFiltrationSump) {
    const sump = options.filtrationSump || {};
    const sumpUnit = sump.unit || unit;
    const sumpType = String(sump.type || 'Undersump');
    const sumpLengthInches = toInches(sump.length as number, sumpUnit);
    const sumpWidthInches = toInches(sump.width as number, sumpUnit);
    const sumpHeightInches = toInches(sump.height as number, sumpUnit);
    const sumpGlass = sump.glassThickness ? normalizeGlass(sump.glassThickness) : glass;
    normalizedSump = {
      type: sumpType,
      unit: sumpUnit,
      glassThickness: sumpGlass,
      lengthInches: round2(sumpLengthInches),
      widthInches: round2(sumpWidthInches),
      heightInches: round2(sumpHeightInches)
    };
    if (!(sumpLengthInches > 0 && sumpWidthInches > 0 && sumpHeightInches > 0)) {
      return { ok: false, error: 'Please give the sump length, width and height (all greater than 0).', autoChangeTo: null };
    }
    const isOverhead = sumpType.toLowerCase() === 'overhead sump';
    let sumpPricePerSqFt = Number(glassPrices[sumpGlass]) || basePricePerSqFt;
    if (isTempered) sumpPricePerSqFt *= 2;
    components.sumpGlass = round2(getGlassAreaSqFt(sumpLengthInches, sumpWidthInches, sumpHeightInches) * sumpPricePerSqFt);
    calculatedPrice += components.sumpGlass;

    components.sumpDividers = getSumpDividerPrice(sump.dividerCount, sumpWidthInches, sumpHeightInches, sumpPricePerSqFt, extraPrices);
    calculatedPrice += components.sumpDividers;
    normalizedSump.dividerCount = Math.max(0, Math.round(Number(sump.dividerCount) || 0));

    if (sump.filterMedias) {
      const liters = (sumpLengthInches / 12) * (sumpWidthInches / 12) * (sumpHeightInches / 12) * 28.316;
      const mediaKg = Math.round(liters * (isOverhead ? 0.18 : 0.04));
      components.filterMedia = round2(mediaKg * extraPrices['Filter Media per kg']);
      calculatedPrice += components.filterMedia;
      normalizedSump.filterMediaKg = mediaKg;
    }
    if (sump.overflowBox) {
      components.overflowBox = extraPrices['Overflow Box'];
      calculatedPrice += components.overflowBox;
    }
    if (sump.lightPrice) {
      components.light = round2(Number(sump.lightPrice) || 0);
      calculatedPrice += components.light;
    }
    if (sump.pumpPrice) {
      components.pump = round2(Number(sump.pumpPrice) || 0);
      calculatedPrice += components.pump;
    }
    // Overhead Sump can swap the standard set (540) for item A-070 "Custom 1/2 Pipe with Separate
    // Drain" at that item's live price; ignored for an Undersump. Mirrors getSumpPipingPrice in
    // custom-aquarium-calculator.js.
    if (isOverhead && sump.pipingSeparateDrain) {
      components.piping = Number(extraPrices['Piping Separate Drain']) || DEFAULT_EXTRA_PRICES['Piping Separate Drain'];
    } else if (sump.piping) {
      components.piping = isOverhead ? extraPrices['Overhead Piping Set'] : extraPrices['Undersump Piping Set'];
    }
    if (sump.allumTopCover) {
      const effectiveWidthInches = isOverhead ? Math.max(0, widthInches - sumpWidthInches) : widthInches;
      const allumRate = buildStickerPriceLookup(options.stickerPricingSetupRows).flat['Allum TopCover'];
      components.allumTopCover = ceilNearest10((lengthInches / 12) * (effectiveWidthInches / 12) * allumRate);
    }
  }

  const lowerOption = optionType.toLowerCase();
  if (lowerOption === 'undersump' || lowerOption === 'overheadsump' || lowerOption === 'overhead sump') {
    calculatedPrice = round2(calculatedPrice * 1.9);
  }
  if (isAio) {
    calculatedPrice = round2(calculatedPrice * 2.4);
  }
  if (isLowIron) {
    calculatedPrice = round2(calculatedPrice * 1.9);
  }
  if (calculatedPrice >= 1000) {
    calculatedPrice = roundNearest10(calculatedPrice);
  }

  if (readyMadePrice != null) calculatedPrice += readyMadePrice;

  if (components.piping > 0) calculatedPrice += components.piping;
  if (components.allumTopCover > 0) calculatedPrice += components.allumTopCover;

  // Background (back panel L x H, + both sides W x H when allSides) / Bottom (L x W) stickers -
  // same as custom-aquarium-calculator.js's stickerBackground/stickerBottom components.
  const stickerBackground = options.stickerBackground || {};
  if (stickerBackground.enabled) {
    const backgroundRate = getAquariumStickerRate(stickerBackground.type, options.stickerPricingSetupRows);
    components.stickerBackground = calculateAquariumStickerPrice(lengthInches, heightInches, backgroundRate);
    if (stickerBackground.allSides) {
      components.stickerBackground += calculateAquariumStickerPrice(widthInches, heightInches, backgroundRate) * 2;
    }
    calculatedPrice += components.stickerBackground;
  }
  const stickerBottom = options.stickerBottom || {};
  if (stickerBottom.enabled) {
    const bottomRate = getAquariumStickerRate(stickerBottom.type, options.stickerPricingSetupRows);
    components.stickerBottom = calculateAquariumStickerPrice(lengthInches, widthInches, bottomRate);
    calculatedPrice += components.stickerBottom;
  }

  if (holeCount > 0) {
    components.holes = round2(holeCount * holePricePerHole);
    calculatedPrice += components.holes;
  }

  if (dividerCount > 0) {
    const dividerAreaSqFt = (widthInches * heightInches) / 144;
    const dividerPriceEach = round2(dividerAreaSqFt * finalPricePerSqFt * 1.2);
    components.divider = round2(dividerPriceEach * dividerCount);
    calculatedPrice += components.divider;
  }

  if (hasAquascapeService) {
    components.aquascapeService = Math.round(gallons * extraPrices['Aquascape per gallon']);
    calculatedPrice += components.aquascapeService;
  }

  if (hasEnclosure || hasTurtleTank) {
    calculatedPrice = round2(calculatedPrice * 2.1);
    if (calculatedPrice >= 1000) {
      calculatedPrice = roundNearest10(calculatedPrice);
    }
  }

  const aquariumOnlyPrice = calculatedPrice;

  if (hasStand && standCalculation) {
    calculatedPrice += components.stand;
  }

  return {
    ok: true,
    totalPrice: round2(calculatedPrice),
    aquariumOnlyPrice: round2(aquariumOnlyPrice),
    readyMadePrice,
    gallons: round2(gallons),
    components,
    requested: { glassThickness: requestedGlass, temperedGlass: requestedTempered },
    normalized: {
      unit,
      option: optionType,
      glassThickness: glass,
      temperedGlass: isTempered,
      panelGlass: panelUpgrades,
      panelGlassText: describePanelGlass(panelUpgrades),
      rimless: isRimless,
      lengthInches: round2(lengthInches),
      widthInches: round2(widthInches),
      heightInches: round2(heightInches),
      sump: normalizedSump,
      stand: standCalculation
    },
    safety,
    safetyNotice,
    standNotice: standCalculation ? standCalculation.notice : null
  };
}

// ============================================================================
// END: ported from custom-aquarium-calculator.js
// ============================================================================

export const TOOLS: Anthropic.Tool[] = [
  {
    name: 'search_items',
    description:
      'Search the store\'s product catalog by name, keyword, brand, or SKU. Use this whenever a customer asks if you carry something, or asks about the price/stock of a specific product. Each result has quantity_in_stock (all-branch total) and stock_by_location (real per-branch count for Amaya and GMA - use that when telling a customer about stock). For Aquarium/Stand/Sump items the stock is the number of finished serial-tracked units on hand (in transit or still being built are NOT counted); for everything else it is the inventory ledger balance. Items with variants also carry stock_by_variant - an array of {option, sku, Amaya, GMA}, one per variant that has stock (option is usually the color, e.g. "Black Sealant", "Clear Sealant", "Black Paint", "White Paint") (variants missing from it have 0 at both branches). Results may include a wholesale_price (only for wholesale-eligible categories, and only when an actual price is set - see the WHOLESALE PRICING rule below for when you\'re allowed to mention it).',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword(s) to search for, e.g. "canister filter" or "betta food".' }
      },
      required: ['query']
    }
  },
  {
    name: 'list_categories',
    description:
      'List all product categories/departments the store carries. Use when a customer asks what kinds of things you sell, or wants to browse rather than search for something specific.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'list_wholesale_prices',
    description:
      'List every item that currently has a wholesale price set (only Aquarium/Stand/Sump Filtration items ever do - see the WHOLESALE PRICING rule). Use this when a customer asks for the wholesale price LIST/catalog/rate sheet in general, not a specific item - for a specific item\'s price use search_items instead.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'list_aquarium_sets',
    description:
      'List the ready-made complete aquarium SETS (SET category packages) - each with its fixed package price, stock, description, and what it comes with. Describe a set in plain words from: (1) "includes" - the set\'s parts (item names + qty) from its package, the store\'s official contents list: name every part from it (never read out item codes or any per-part price); (2) DESCRIPTION - extra details only, for things the package doesn\'t list (e.g. filter media, overflow box, stickers, sealant/paint color options) - if it disagrees with the package (a different size, pump or part), the package wins; (3) "store_selected" - parts the set ALSO comes with whose exact model the STORE picks when preparing the set (e.g. Lights, Pump, Pipes) - say the set includes them, but the customer does not choose the model/brand; (4) "not_included" - parts this set does NOT come with (e.g. a top-filter set with no Sump) - say so plainly if relevant, and they can be bought separately as add-ons. If includes/store_selected/not_included are null, the set has no package details yet - go by the description only. Use this whenever a customer asks for a complete setup / full setup / package, BEFORE building a custom quote, so you can offer a matching ready-made set first. Don\'t guess at anything these fields don\'t say.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'list_new_arrivals',
    description:
      'List the NEW ARRIVALS - fish and aquatic plants that just arrived at our stores (received at Amaya or GMA in the last several days), newest first, each with the branch it arrived at and the date. Use when a customer asks "what\'s new", "any new fish", "new arrivals", "bagong dating", or what fresh stock a branch just got. Name the items and the branch; for price or current stock look the item up with search_items / list_items_in_category (this list has no prices). If the list is empty, say no new batch has arrived in the last few days and offer what is currently in stock instead.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'list_items_in_category',
    description:
      'List active items in one specific category, with price and stock (quantity_in_stock is the all-branch total; stock_by_location is the per-branch count for Amaya and GMA - use that when telling a customer about stock; for Aquarium/Stand/Sump items it counts finished serial-tracked units on hand only; items with variants also carry stock_by_variant, an array of {option (usually the color), sku, Amaya, GMA} per in-stock variant). Use after list_categories, or when the customer names a category directly (e.g. "what filters do you have").',
    input_schema: {
      type: 'object',
      properties: {
        category_code: { type: 'string', description: 'The category code, from list_categories.' }
      },
      required: ['category_code']
    }
  },
  {
    name: 'get_order_status',
    description:
      'Look up the status of a previously placed order by its order number. Works for a portal Automated Order (format AO-xxxxx, e.g. from a custom quote), a regular Online Order placed through Pancake/checkout, or a Walk-in Order bought at one of our stores (by its POS receipt number, e.g. RS-0000010861, or its order ID - newer walk-ins have order IDs like WI-00012, printed on their receipt) - just pass whatever number the customer gives you, this tries all of them. Results include payment (total, amount paid, balance, Xendit online payments, and a payLink only when online payment is available) - use it for "paid na ba?" questions - and the order\'s items (name and quantity) - use them to check complaints about missing/extra/wrong items - plus acceptance (when the customer confirmed the itemized receipt, when it was delivered) for "that\'s not what I expected" complaints.An Online Order result also includes a receiptUrl link to a printable/PDF-saveable receipt page, for when the customer specifically asks for a receipt rather than just a status update (Walk-in Orders have none). Never call this without an order number - if the customer only says "my order", ask them for the order number (or, for an in-store purchase, the receipt number) first.',
    input_schema: {
      type: 'object',
      properties: {
        order_no: { type: 'string', description: 'The order number, e.g. AO-00001, a Pancake Online Order ID, a walk-in order ID like WI-00012, or a store receipt number like RS-0000010861.' }
      },
      required: ['order_no']
    }
  },
  {
    name: 'escalate_to_staff',
    description:
      'Notify store staff that this conversation needs a human follow-up. Use for refund requests, complaints, damaged/wrong/missing items (first ask what the issue is and check the order with get_order_status per HANDLING COMPLAINTS, so the reason says exactly what is wrong), or when the customer explicitly asks for a person. Do NOT use this just because a customer asked for a discount or a lower price - decline that yourself per the DISCOUNTS / PRICE CHANGES rule instead; only escalate if they turn it into a complaint or keep insisting after you\'ve declined.',
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Brief summary of why this needs staff attention.' }
      },
      required: ['reason']
    }
  },
  {
    name: 'log_capability_gap',
    description:
      'Call this when you genuinely do not have the knowledge, pricing, or tools to answer something - a type of request you were never given information about (e.g. a repair job type compute_repair_quote doesn\'t cover, like a cracked stand frame or filtration/electrical repair, as opposed to a glass panel replacement or resealing/leak repair you CAN quote with compute_repair_quote). Do NOT use this for things you already know how to handle but that need a human to finish - use escalate_to_staff for those instead. Always tell the person honestly first that this isn\'t something you\'re programmed to help with yet, THEN call this tool - never claim their request was sent somewhere or that an answer is coming if nothing was actually set in motion.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The customer/staff request, as close to verbatim as possible.' }
      },
      required: ['question']
    }
  },
  {
    name: 'compute_aquarium_quote',
    description:
      'Compute a real price quote for a custom aquarium tank (optionally with a sump add-on). NOT for a sump bought on its own - that is compute_sump_quote. Only for a CUSTOM build - first check the ready-made standard aquariums with list_items_in_category("AQUARIUM") and offer one that fits the requested size (see the STANDARD SIZE FIRST rule); never assume custom just because the customer gave dimensions. Ask for length/width/height and glass thickness at minimum; ask about a matching stand only if the customer mentions wanting one. This is the store\'s own official pricing formula - the exact same one staff use - so state the result with confidence, not as a rough estimate. Never state a price for a custom tank without calling this tool first.',
    input_schema: {
      type: 'object',
      properties: {
        length: { type: 'number', description: 'Tank length.' },
        width: { type: 'number', description: 'Tank width.' },
        height: { type: 'number', description: 'Tank height.' },
        unit: { type: 'string', enum: ['Inches', 'cm', 'mm', 'ft'], description: 'Defaults to Inches if not specified.' },
        glass_thickness: { type: 'string', enum: ['3mm', '6mm', '10mm', '12mm', '19mm'], description: 'Defaults to 6mm if not specified. Any tank 4 feet (48 inches) tall or more is automatically upgraded to 19mm (3/4 inch) glass for safety, whatever is passed here.' },
        tempered_glass: { type: 'boolean' },
        low_iron: { type: 'boolean', description: 'The WHOLE tank is low iron. For just one or some panels use panel_glass instead.' },
        panel_glass: {
          type: 'array',
          description: 'Mixed glass: only the panels the customer wants upgraded, with the rest staying as the tank\'s own glass. Use this when they want e.g. only the front panel low iron or tempered. Do not also set tempered_glass or low_iron unless the whole tank has that glass too.',
          items: {
            type: 'object',
            properties: {
              panel: { type: 'string', enum: ['front', 'back', 'left', 'right', 'bottom'] },
              tempered: { type: 'boolean' },
              low_iron: { type: 'boolean' }
            },
            required: ['panel']
          }
        },
        rimless: { type: 'boolean', description: 'Rimless tank (no top frame bracing) - requires thicker glass than a braced tank of the same size (6mm from 10 gallons; 10mm from 30 gallons or over 15 inches tall / 48 inches long). Set true if the customer asks for rimless OR says they will use a hang-on-back (HOB) filter, since a hang-on-back setup calls for a rimless tank.' },
        high_strip: { type: 'boolean', description: 'An extra glass strip along the top rim.' },
        hole_count: { type: 'integer', description: 'Number of drilled holes for the aquarium, if any. Flat rate per hole - ask the customer how many they need before including this.' },
        divider_count: { type: 'integer', description: 'Number of internal glass dividers/partitions, if any. Priced from the tank\'s own glass rate for a Width x Height panel, plus 20%, per divider.' },
        add_sump: { type: 'boolean', description: 'Set true to include a filtration sump (part of a complete setup). Sump size defaults to the standard (same length as the tank x 18 x 18in for an Undersump, x 6 x 6in for an Overhead Sump) when sump_length/sump_width/sump_height are left out. Cannot be combined with enclosure.' },
        sump_type: { type: 'string', enum: ['Undersump', 'Overhead Sump'], description: 'Undersump = the sump sits inside the stand under the tank (usually with an overflow box); Overhead Sump = a tray sump on top of the tank. Defaults to Undersump. Only used when add_sump is true.' },
        sump_length: { type: 'number', description: 'Sump length, same unit as the tank. Leave out for the standard (same as the tank length) - only pass a shorter/longer one when the CUSTOMER asked for that size, never pick a smaller sump yourself. Only used when add_sump is true.' },
        sump_width: { type: 'number', description: 'Sump width, same unit as the tank. Leave out for the standard (18in Undersump / 6in Overhead Sump) unless the customer gave a size. Only used when add_sump is true.' },
        sump_height: { type: 'number', description: 'Sump height, same unit as the tank. Leave out for the standard (18in Undersump / 6in Overhead Sump) unless the customer gave a size. Only used when add_sump is true.' },
        sump_glass_thickness: { type: 'string', enum: ['3mm', '6mm', '10mm', '12mm'], description: 'Sump glass, chosen apart from the tank\'s glass (a 10mm tank does not mean a 10mm sump). Undersump: REQUIRED - ask the customer which they prefer (6mm standard, 10mm or 12mm thicker), never choose for them. Overhead Sump: leave out for the standard 6mm unless the customer asks for thicker. Only used when add_sump is true.' },
        sump_divider_count: { type: 'integer', description: 'Chamber dividers in the sump, at least 1. Leave out for the standard count (our standard is 3, plus 1 for every foot of sump length past 3 ft (48in = 4, 60in = 5)); pass a number only when the customer asks for a different count. Not the same as divider_count, which is for the tank.' },
        sump_filter_media: { type: 'boolean', description: 'Include filter media for the sump (amount in kg is worked out from the sump size). Only used when add_sump is true.' },
        sump_piping: { type: 'boolean', description: 'Include the standard set of piping/plumbing. Only used when add_sump is true.' },
        sump_piping_separate_drain: { type: 'boolean', description: 'Overhead Sump only: use the Custom 1/2" Pipe with Separate Drain instead of the standard set of piping (it REPLACES sump_piping, do not set both). Ignored for an Undersump. Only used when add_sump is true.' },
        sump_overflow_box: { type: 'boolean', description: 'Include an overflow box (normally for an Undersump). Only used when add_sump is true.' },
        sump_allum_top_cover: { type: 'boolean', description: 'Include an aluminum top cover for the tank. Only used when add_sump is true.' },
        pump_item_code: { type: 'string', description: 'Item code of the submersible pump to include, taken from list_items_in_category with category_code "PUMP" (pick one with the customer, or suggest one that fits the tank). Priced at that item\'s own catalog price. Only used when add_sump is true.' },
        pump_quantity: { type: 'integer', description: 'How many of that pump per sump. Defaults to 1.' },
        light_item_code: { type: 'string', description: 'Item code of the light to include, taken from list_items_in_category with category_code "LIGHTS". Priced at that item\'s own catalog price. Only used when add_sump is true.' },
        light_quantity: { type: 'integer', description: 'How many of that light per sump. Defaults to 1.' },
        sticker_background: { type: 'string', enum: ['none', 'plain', 'tiles'], description: 'Background sticker on the back glass: "plain" (Plain Sticker) or "tiles" (Sticker Tiles). Leave out / "none" unless the customer asks for a background sticker. Priced per sq ft of the back panel (Length x Height), rounded up to the nearest 10.' },
        sticker_background_all_sides: { type: 'boolean', description: 'Also cover both side panels (Width x Height each) with the background sticker, not just the back. Only used when sticker_background is plain/tiles.' },
        sticker_bottom: { type: 'string', enum: ['none', 'plain', 'tiles'], description: 'Bottom sticker under the tank floor (Length x Width): "plain" or "tiles". Leave out / "none" unless the customer asks for one.' },
        enclosure: { type: 'boolean', description: 'Set true if the customer wants an enclosure - a dry terrarium/vivarium-style glass build (e.g. for reptiles, amphibians, insects) with sliding glass front doors and a mesh screen top, no water. It raises the aquarium price, so only set it when they ask for an enclosure/terrarium/vivarium. Cannot be combined with turtle_tank.' },
        aio: { type: 'boolean', description: 'Set true if the customer wants an AIO (All-In-One) aquarium - the filtration is built into the tank itself, either as a back filter (a glass wall behind the display area with its own chambers) or a side filter (the chambers at the left or right end), so no sump or external filter is needed. Same price either way; put which one (back / left side / right side) in build_notes. It costs much more than a plain tank of the same size, so only set it when they ask for AIO / all-in-one / a built-in back or side filter. Cannot be combined with add_sump or enclosure; needs at least 6mm glass (3mm is raised to 6mm automatically).' },
        turtle_tank: { type: 'boolean', description: 'Set true if the customer wants a turtle tank - an aquarium with a built-in basking area (a ledge above the water line with a ramp into the water). It raises the aquarium price, so only set it when they ask for a turtle tank / basking area.' },
        add_stand: { type: 'boolean', description: 'Set true only if the customer wants a matching stand included.' },
        stand_layers: { type: 'integer', description: 'Number of stand shelves/layers, minimum 2. Only used when add_stand is true.' },
        stand_extra_vertical_braces: { type: 'integer', description: 'Extra front-to-back ("vertical") braces inside EACH stand layer, on top of the standard 1 per 3ft of length that every stand already has (0-10, default 0). Only set it when the customer asks for more/extra braces or a stronger/reinforced frame. Only used when add_stand is true.' },
        stand_horizontal_braces: { type: 'integer', description: 'Left-to-right ("horizontal") braces running the full length inside EACH stand layer (0-10, default 0 - a standard stand has none). Only set it when the customer asks for them. Only used when add_stand is true.' },
        stand_tubular: { type: 'string', enum: ['1x1', '1.5x1.5', '2x2'], description: 'Stand frame tubular size. Only used when add_stand is true.' },
        stand_stainless: { type: 'boolean', description: 'Stainless steel stand frame instead of regular. Only used when add_stand is true.' },
        stand_paint: { type: 'string', enum: ['Black', 'White'], description: 'Stand paint color, if the customer said (not for a stainless stand). Doesn\'t change the price - it\'s shown on the drawing link. Only used when add_stand is true.' },
        stand_cabinet: { type: 'boolean', description: 'Enclose the stand as a cabinet (18mm laminated plywood front doors, sides and closed back). Only used when add_stand is true.' },
        cabinet_type: { type: 'string', enum: ['Laminated Plywood', 'Aluminum'], description: 'Material for the cabinet AND canopy: "Laminated Plywood" (18mm, default) or "Aluminum" (4mm ACP aluminum composite panels, pricier). Only used when stand_cabinet or canopy is true.' },
        stand_cabinet_doors: { type: 'integer', description: 'Number of cabinet doors. Leave out to use the default (2 doors per 3ft of length, e.g. 3ft = 2 doors, 6ft = 4 doors). Only used when stand_cabinet is true.' },
        canopy: { type: 'boolean', description: 'Add a canopy (18mm laminated plywood box cover on top of the tank). Only used when add_stand is true.' },
        canopy_height: { type: 'number', description: 'Canopy height, in the same unit as the tank. Leave out to use the default 6 inches. Only used when canopy is true.' },
        sealant: { type: 'string', enum: ['Clear', 'Black'], description: 'Sealant (silicone) color, if the customer said. Doesn\'t change the price - it\'s shown on the drawing link.' },
        build_notes: { type: 'string', description: 'Short build details that the price doesn\'t capture but the drawing should show, e.g. hole placement/size ("2 holes, right side, for 1/2 inch pipe, 4 inches from top"). Shown as the drawing link\'s note.' }
      },
      required: ['length', 'width', 'height']
    }
  },
  {
    name: 'compute_sump_quote',
    description:
      'Compute a real price quote for a custom SUMP / filtration bought ON ITS OWN - no aquarium (e.g. "magkano sump 36x18x18", "sump lang", a sump for a tank they already have). Never use compute_aquarium_quote for this: that prices a glass TANK, and a tank with a sump add-on still charges for the tank. The reverse also holds: if the SAME quote also has a custom tank you are pricing with compute_aquarium_quote, do NOT use this tool - set add_sump (and the sump_* options) on that compute_aquarium_quote call instead, so the sump is in its totalPrice and on its aquariumDrawingUrl (a separate sump quote leaves it off the drawing). Same official formula as the staff calculator\'s "Sump only" build and Order Now\'s Customize > Filtration. Show the result\'s priceLines and totalPrice; order it as item_code "CUSTOM-SUMP" with custom_price = totalPrice.',
    input_schema: {
      type: 'object',
      properties: {
        length: { type: 'number', description: 'Sump length.' },
        width: { type: 'number', description: 'Sump width.' },
        height: { type: 'number', description: 'Sump height.' },
        unit: { type: 'string', enum: ['Inches', 'CM', 'Feet', 'MM'], description: 'Unit for length/width/height. Defaults to Inches.' },
        sump_type: { type: 'string', enum: ['Undersump', 'Overhead Sump'], description: 'Undersump = sits inside the stand under the tank; Overhead Sump = a tray sump on top of the tank. Defaults to Undersump - ask if they haven\'t said.' },
        glass_thickness: { type: 'string', enum: ['3mm', '6mm', '10mm', '12mm'], description: 'Sump glass. Undersump: REQUIRED - ask the customer which they prefer (6mm standard, 10mm or 12mm thicker), never choose for them. Overhead Sump: leave out for the standard 6mm unless they ask for thicker.' },
        divider_count: { type: 'integer', description: 'Chamber dividers, at least 1. Leave out for the standard count (our standard is 3, plus 1 for every foot of sump length past 3 ft (48in = 4, 60in = 5)); pass a number only when the customer asks for a different count.' },
        filter_media: { type: 'boolean', description: 'Include filter media (kg worked out from the sump size).' },
        piping: { type: 'boolean', description: 'Include the standard set of piping/plumbing.' },
        piping_separate_drain: { type: 'boolean', description: 'Overhead Sump only: the Custom 1/2" Pipe with Separate Drain INSTEAD of the standard piping (do not set both). Ignored for an Undersump.' },
        overflow_box: { type: 'boolean', description: 'Include an overflow box (normally for an Undersump).' },
        allum_top_cover: { type: 'boolean', description: 'Include an aluminum top cover sized to the sump.' },
        pump_item_code: { type: 'string', description: 'Item code of a submersible pump from list_items_in_category with category_code "PUMP". Priced at its own catalog price.' },
        pump_quantity: { type: 'integer', description: 'How many of that pump. Defaults to 1.' },
        light_item_code: { type: 'string', description: 'Item code of a light from list_items_in_category with category_code "LIGHTS". Priced at its own catalog price.' },
        light_quantity: { type: 'integer', description: 'How many of that light. Defaults to 1.' }
      },
      required: ['length', 'width', 'height']
    }
  },
  {
    name: 'compute_delivery_quote',
    description:
      'Compute the delivery fee from a store branch to a customer address, using the store\'s own official distance-based formula - the exact same one staff use. Ask which branch (Amaya or GMA) if not already known, and get the full delivery address. State the result with confidence, not as a rough estimate. Never state a delivery fee without calling this tool first.',
    input_schema: {
      type: 'object',
      properties: {
        origin_location: { type: 'string', enum: ['Amaya', 'GMA'], description: 'Which store branch delivers the order.' },
        destination_address: { type: 'string', description: 'The customer\'s full delivery address.' },
        destination_latitude: { type: 'number', description: 'Optional - only when the customer sent a "📍 My delivery location" message: the latitude from its google.com/maps?q=LAT,LNG link. The fee is then measured to that exact pin.' },
        destination_longitude: { type: 'number', description: 'Optional - the longitude from that same link (pass both or neither).' }
      },
      required: ['origin_location', 'destination_address']
    }
  },
  {
    name: 'compute_lalamove_quote',
    description:
      'Gets a REAL Lalamove courier price quote (a live call to Lalamove\'s own API) for a customer who wants to arrange their own Lalamove delivery, as opposed to the store\'s own truck (use compute_delivery_quote for that instead - ask the customer which they want if not already clear). If the exact address can\'t be pinpointed, this automatically falls back to the barangay/city level and the result comes back with approximate: true plus an approximateNote - when that happens, tell the customer plainly the fee is an estimate based on their general area (not the exact address) and may change slightly, don\'t present it as exact. QUOTE ONLY - this cannot actually book the Lalamove ride; if the customer wants to proceed, tell them staff will arrange the actual booking. The quote works any time, but a Lalamove can only be booked while the shop is open - if it is closed right now, follow the LALAMOVE ONLY DURING STORE HOURS rule when you give the quote. Before calling, first work out and tell the customer in plain language what size vehicle to book based on what they are having delivered, then pass that as vehicle_type: MOTORCYCLE for a single small/light item (e.g. food, small accessories, a small filter); SEDAN for a few boxes or one small-to-medium item; MPV for a small aquarium/stand or several items; TRUCK330 (a small van/L300-style truck) for a medium-to-large aquarium or stand, or several bulky items; 2000KG_ALUMINUM (a 2-ton truck) for a very large aquarium/stand, multiple large items, or anything unusually bulky/heavy. If the customer asks for a different vehicle than you recommended, use theirs instead. Ask which branch (Amaya or GMA) and the full delivery address if not already known.',
    input_schema: {
      type: 'object',
      properties: {
        origin_location: { type: 'string', enum: ['Amaya', 'GMA'], description: 'Which store branch the item ships from.' },
        destination_address: { type: 'string', description: 'The customer\'s full delivery address.' },
        vehicle_type: {
          type: 'string',
          enum: ['MOTORCYCLE', 'SEDAN', 'MPV', 'TRUCK330', '2000KG_ALUMINUM'],
          description: 'The Lalamove vehicle class that fits what is being delivered - see this tool\'s own description for how to pick one.'
        },
        destination_latitude: { type: 'number', description: 'Optional - only when the customer sent a "📍 My delivery location" message: the latitude from its google.com/maps?q=LAT,LNG link. The quote is then to that exact pin (never approximate).' },
        destination_longitude: { type: 'number', description: 'Optional - the longitude from that same link (pass both or neither).' }
      },
      required: ['origin_location', 'destination_address', 'vehicle_type']
    }
  },
  {
    name: 'compute_sticker_quote',
    description:
      'Compute a real price quote for a custom accessory/sticker/background (Plain Sticker, Tiles Sticker, Acrylic, Acrylic Sump Cover, Allum TopCover, Rubber Matting, Glass, Marine Plywood, or Laminated Plywood) - the store\'s own official pricing formula, the exact same live rates staff use. Priced from Length x Width only (no height - these are flat pieces). Ask for the type, and thickness if that type needs one (Rubber Matting/Glass/Marine Plywood/Laminated Plywood only - Plain Sticker/Tiles Sticker/Acrylic/Acrylic Sump Cover/Allum TopCover have a single flat rate with no thickness choice). State the result with confidence, not as a rough estimate. Never state accessory/sticker/background pricing without calling this tool first - do not recite or guess a price from memory, even if you think you know it.',
    input_schema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['Plain Sticker', 'Tiles Sticker', 'Acrylic', 'Acrylic Sump Cover', 'Allum TopCover', 'Rubber Matting', 'Glass', 'Marine Plywood', 'Laminated Plywood'],
          description: 'Which accessory/sticker/background type.'
        },
        length: { type: 'number', description: 'Length.' },
        width: { type: 'number', description: 'Width.' },
        unit: { type: 'string', enum: ['Inches', 'cm', 'mm', 'ft'], description: 'Defaults to Inches if not specified.' },
        thickness: { type: 'string', enum: ['3mm', '6mm', '10mm', '12mm', '18mm', '19mm'], description: 'Only used for Rubber Matting (3/6/10/12mm), Glass (3/6/10/12mm, or 19mm = 3/4 inch glass) or Marine Plywood/Laminated Plywood (6/18mm only). Defaults to 6mm if that type needs a thickness and none is given.' },
        is_repair: { type: 'boolean', description: 'Only for type=Glass: true if this is a repair/resurfacing job on existing glass rather than a fresh install - priced at 2.5x the normal rate.' },
        is_tempered: { type: 'boolean', description: 'Only for type=Glass: true if the customer wants tempered glass - priced at 2x the normal glass rate.' },
        color: { type: 'string', enum: ['Black', 'White', 'Blue'], description: 'Only for Plain Sticker, Tiles Sticker and Acrylic - the only colors offered are Black, White and Blue. Doesn\'t change the price. Pass it if the customer already said; before ordering one of these types you MUST have it (ask "Black, White or Blue?").' }
      },
      required: ['type', 'length', 'width']
    }
  },
  {
    name: 'compute_repair_quote',
    description:
      'Compute a real price quote for repairing/refurbishing an aquarium the customer ALREADY OWNS (a broken/cracked glass panel that needs replacing, or resealing a leak) - the store\'s own official repair pricing formula, the exact same live rates staff use. Only covers glass panel replacement and resealing/leak repair - for any other kind of repair (stand frame, electrical/pump, filtration, etc.) use log_capability_gap instead, this tool cannot quote that. Ask for the aquarium\'s OVERALL Length/Width/Height first (never ask the customer to measure just the damaged panel by itself - each panel\'s own size is worked out from the overall dimensions, same convention as compute_aquarium_quote: Bottom = Length x Width, Front/Back = Length x Height, Left/Right = Width x Height). For repair_type "panel", also ask which panel(s) are damaged (one or more of Bottom/Front/Back/Left/Right) and the glass thickness if known (defaults to 6mm if not given). For repair_type "reseal" (resealing/leak repair), no panel or thickness is needed - it is priced by an estimated tank size tier from the same dimensions, not a per-panel amount. State the result with confidence, not as a rough estimate. Never state repair pricing without calling this tool first. This is QUOTE ONLY - it cannot place an actual repair job; if the customer wants to proceed, tell them staff will need to arrange drop-off/scheduling, then call escalate_to_staff.',
    input_schema: {
      type: 'object',
      properties: {
        repair_type: { type: 'string', enum: ['panel', 'reseal'], description: '"panel" for a broken/cracked glass panel that needs replacing, "reseal" for resealing/a leak.' },
        length: { type: 'number', description: 'Aquarium overall length.' },
        width: { type: 'number', description: 'Aquarium overall width.' },
        height: { type: 'number', description: 'Aquarium overall height.' },
        unit: { type: 'string', enum: ['Inches', 'cm', 'mm', 'ft'], description: 'Defaults to Inches if not specified.' },
        panels: {
          type: 'array',
          items: { type: 'string', enum: ['Bottom', 'Front', 'Back', 'Left', 'Right'] },
          description: 'REQUIRED when repair_type is "panel": which panel(s) are damaged. Ignored for "reseal".'
        },
        glass_thickness: { type: 'string', enum: ['3mm', '6mm', '10mm', '12mm'], description: 'Only used when repair_type is "panel". Defaults to 6mm if not specified.' },
        glass_type: { type: 'string', enum: ['regular', 'tempered', 'low_iron', 'low_iron_tempered'], description: 'Only used when repair_type is "panel": the replacement glass type - "low_iron" is low-iron/ultra-clear glass that is NOT tempered, "low_iron_tempered" is low-iron that is also tempered. Tempered and low-iron cost more than regular. If the aquarium height is 36 inches or more, every panel is automatically priced as tempered (regular -> tempered, low_iron -> low_iron_tempered) - the result marks it. Defaults to "regular" if not specified - ask whether the tank has tempered and/or low-iron glass.' }
      },
      required: ['repair_type', 'length', 'width', 'height']
    }
  },
  {
    name: 'send_item_image',
    description:
      'Sends a photo of a specific product to the customer on Messenger. Only call this AFTER the customer explicitly agrees to see a picture - when a customer asks about a product, first offer in your reply ("want me to send a photo?") and wait for them to say yes before calling this. Requires the item_code from a prior search_items or list_items_in_category result - never guess a code.',
    input_schema: {
      type: 'object',
      properties: {
        item_code: { type: 'string', description: 'The item\'s code, from search_items or list_items_in_category.' }
      },
      required: ['item_code']
    }
  },
  {
    name: 'send_sticker_color_sample',
    description:
      'Sends sample photos of a sticker color (Black, White or Blue - the only colors for Plain Sticker, Tiles Sticker and Acrylic) to the customer on Messenger: real tanks/pieces we\'ve done in that color. Same rule as send_item_image: offer first ("want me to send sample photos?") and only call this after they say yes. To show all three colors, call it once per color.',
    input_schema: {
      type: 'object',
      properties: {
        color: { type: 'string', enum: ['Black', 'White', 'Blue'], description: 'Which color\'s samples to send.' }
      },
      required: ['color']
    }
  },
  {
    name: 'send_promo_image',
    description:
      'Sends a promo/sale flyer image to the customer on Messenger. Only for an image URL the store owner listed in the ADDITIONAL DIRECTIONS FROM THE STORE OWNER section - copy that URL exactly; any other URL is refused. Use it when those directions say to share the flyer (e.g. the customer asks for a photo or more details of the promo). If it says photo sending isn\'t available (website chat), paste the URL as a link in your reply instead.',
    input_schema: {
      type: 'object',
      properties: {
        image_url: { type: 'string', description: 'The flyer image URL, copied exactly from the store owner\'s directions.' }
      },
      required: ['image_url']
    }
  },
  {
    name: 'react_to_message',
    description:
      'Puts an emoji reaction on the customer\'s latest Messenger message, the way a person would tap ❤️ on it. This is in addition to your normal text reply and never replaces it. Call it at most once per customer message. ALWAYS ❤️ when they thank you ("thank you", "salamat", "ty") or say something kind, and when they send a photo of their tank or fish. Also ❤️ when they confirm something (a booking, a payment sent, "ok noted"), and 😆 for a joke. Don\'t react to plain questions, complaints, or angry or sad messages. A 😢 is fine for a fish that died, but always reply with words too. Only ❤️, 😆 and 😢 are allowed (never 👍, 😮 or 😠). This only works on Facebook Messenger. If the result says it isn\'t available, just carry on without mentioning it.',
    input_schema: {
      type: 'object',
      properties: {
        reaction: { type: 'string', enum: ['love', 'smile', 'sad'], description: 'love = ❤️, smile = 😆, sad = 😢.' }
      },
      required: ['reaction']
    }
  },
  {
    name: 'create_location_pin_link',
    description:
      'Creates a one-time link to our map page where the customer pins their exact delivery location (phone GPS, search, or tapping the map) and adds a landmark - the pin then comes back into this conversation as their "📍 My delivery location" message. Use it when a delivery is being arranged and you need their location: they ask how to send their location/pin, their address is vague or incomplete (no street/barangay, "near the church"), or a driver will need to find them. Don\'t use it if they already sent a "📍 My delivery location" message (unless they say it\'s wrong), and don\'t send it for pickup-only orders. Put the returned link in your reply exactly as given, with a short line asking them to pin their location there.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'get_driver_location',
    description:
      'TEST TOOL - checks whether a delivery driver is currently out and tracking, and returns a live-updating tracking link plus how long ago their GPS last updated. Call this immediately whenever a customer asks where the driver is - never ask for an order number first, this tool has nothing to do with orders yet (it is not matched to any specific customer/order - it just reports whichever driver is currently tracking, for testing that GPS reporting works end-to-end). Share the liveTrackingUrl link (a page that keeps updating as the driver moves - tell the customer that) and minutesSinceUpdate directly in your reply; mapsUrl is a fallback snapshot pin only, mention it as an alternative, not the main link. Optionally pass destination_address (ask the customer for their delivery address first, only if they want an ETA) to also estimate driving distance/time from the driver\'s current position to that address. Never state an ETA without calling this tool first.',
    input_schema: {
      type: 'object',
      properties: {
        destination_address: {
          type: 'string',
          description: 'Optional - a delivery address to estimate distance/ETA from the driver\'s current location to.'
        }
      }
    }
  },
  {
    name: 'save_customer_info',
    description:
      'Saves whatever the customer just told you about themselves (name and/or phone number and/or address) to their permanent customer record for this Page - independent of placing an order. Call this AS SOON AS the customer gives you any of these, even if they are just chatting and haven\'t ordered anything yet (e.g. they type their name because you asked, or mention their address in passing) - don\'t wait for create_order to be the only place this gets saved. Pass only the field(s) they actually just gave; never guess or invent a value for a field they didn\'t mention.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The customer\'s name, exactly as they gave it (or confirmed using their Facebook name).' },
        phone: { type: 'string', description: 'A valid PH mobile number, e.g. 09171234567.' },
        address: { type: 'string', description: 'Their home/delivery address.' }
      }
    }
  },
  {
    name: 'create_order',
    description:
      'Saves a REAL order for the customer in the store\'s system, right now (staff then review and confirm it - it is not sent to the order system until they do). Only ever call this after ALL of the following are true: (1) EITHER (only while ONLINE PAYMENT STATUS is OFF) the customer has ALREADY sent proof of a downpayment or full payment (a payment screenshot - check the conversation for a prior message acknowledging one; never on a verbal promise to pay later), OR check_online_payment said online payment is available and the customer chose to pay online (then pass pay_online: true - no proof needed), OR the customer themselves asked to pay cash on delivery (then pass cash_on_delivery: true - see the CASH ON DELIVERY rule), (2) you know exactly which items and quantities they want, using ONLY item_code values returned by a prior search_items or list_items_in_category call - never invent, guess, or reuse a code from a different conversation, (3) you have a name for them (offer to use CUSTOMER\'S FACEBOOK NAME if it\'s known - see the system prompt - rather than always asking them to type it), a valid PH mobile number, and their address (never ask "pickup or delivery" - just ask for the address to save; always pass fulfillment_type as Delivery). Ask for whatever is still missing before calling this, do not guess it. See the PLACING ORDERS system prompt rules for whether this is a second/new order for a conversation that already has one. After a successful call, follow the PLACING ORDERS receipt rule (order number, recap, receiptUrl, confirmation ask) and say staff will review and confirm it shortly.',
    input_schema: {
      type: 'object',
      properties: {
        customer_name: { type: 'string', description: 'The name to put on the order - either the customer\'s confirmed Facebook name, or whatever name they gave instead.' },
        customer_phone: { type: 'string', description: 'A valid PH mobile number, e.g. 09171234567.' },
        customer_email: { type: 'string', description: 'Optional.' },
        fulfillment_type: { type: 'string', enum: ['Pickup', 'Delivery'], description: 'Always pass Delivery - never ask the customer to choose, just collect their address below.' },
        delivery_address: { type: 'string', description: 'The customer\'s address - always ask for and save this.' },
        location: { type: 'string', enum: ['Amaya', 'GMA'], description: 'Which branch fulfills this order. Ask if not already clear; if you truly cannot tell, use the DEFAULT BRANCH given in your instructions.' },
        items: {
          type: 'array',
          description: 'One entry per distinct item. item_code MUST come from a prior search_items or list_items_in_category result in THIS conversation - never invented - EXCEPT for a custom-built aquarium/stand, a sump bought on its own, or a custom accessory/sticker, which have no real catalog price: use the literal item_code "CUSTOM-AQUARIUM", "CUSTOM-STAND", "CUSTOM-SUMP" or "CUSTOM-STICKER" for that line instead (see those fields\' own descriptions).',
          items: {
            type: 'object',
            properties: {
              item_code: { type: 'string', description: 'A real catalog code from search_items/list_items_in_category, OR the literal string "CUSTOM-AQUARIUM"/"CUSTOM-STAND" for a custom-built one, "CUSTOM-SUMP" for a sump bought on its own (compute_sump_quote), or "CUSTOM-STICKER" for a custom accessory/sticker/panel quoted with compute_sticker_quote (never a made-up code).' },
              quantity: { type: 'integer' },
              variant: { type: 'string', description: 'REQUIRED when the product comes in more than one option (e.g. aquariums/sumps: "Black Sealant" or "Clear Sealant"; stands: "Black Paint" or "White Paint") - the option the customer actually chose, or its SKU (e.g. "AQ-024-BlackSealant"). Never leave the chosen color only in notes - this field is what tags the right variant in Pancake. If you don\'t know which option they want, ask before ordering. Ignored for CUSTOM-AQUARIUM/CUSTOM-STAND/CUSTOM-SUMP/CUSTOM-STICKER.' },
              custom_price: { type: 'number', description: 'REQUIRED when item_code is "CUSTOM-AQUARIUM", "CUSTOM-STAND", "CUSTOM-SUMP" or "CUSTOM-STICKER", ignored otherwise: the exact price PER PIECE already confirmed with the customer in THIS conversation - for CUSTOM-AQUARIUM/CUSTOM-STAND the compute_aquarium_quote total (aquariumDrawingUrl\'s totalPrice, or the stand-only price), for CUSTOM-SUMP the compute_sump_quote totalPrice, for CUSTOM-STICKER the compute_sticker_quote totalPrice for one piece (put the number of pieces in quantity). Never a number you calculate, estimate, or round yourself.' },
              notes: { type: 'string', description: 'Optional per-item note. REQUIRED when item_code is "CUSTOM-AQUARIUM", "CUSTOM-STAND", "CUSTOM-SUMP" or "CUSTOM-STICKER": the full spec exactly as confirmed with the customer - for a sump: Undersump/Overhead, L x W x H with unit, glass thickness, and each extra (piping, overflow box, filter media kg, pump, light); for a tank/stand: dimensions, glass thickness, tempered/rimless, sealant color, stand tubular size/layers; for a sticker: type (e.g. Plain Sticker, Tiles Sticker, Acrylic, Glass), "Color: Black/White/Blue" for Plain Sticker/Tiles Sticker/Acrylic (required), length x width with unit, thickness if any, tempered/repair if any, and what it is for. This is what tells staff/the workshop what to actually make, since the product tag alone doesn\'t carry it. For a SET line: the customer\'s choices for the set\'s own parts, e.g. "Stand: Black Paint, Sealant: Black".' },
              extra_to_set: { type: 'boolean', description: 'Only for a part a set on this order ALREADY includes (e.g. its stand) that the customer clearly asked to buy as an EXTRA one on top of the set\'s own. Never set it just to record a color/option - that goes in the set line\'s notes.' }
            },
            required: ['item_code', 'quantity']
          }
        },
        notes: { type: 'string', description: 'Optional - anything else staff should know about this order as a whole (not item-specific - use each item\'s own notes for that).' },
        pay_online: { type: 'boolean', description: 'true ONLY when check_online_payment said online payment is available and the customer chose to pay online. Saves the order unpaid and returns its payLink. Leave out when they already sent payment proof.' },
        cash_on_delivery: { type: 'boolean', description: 'true ONLY when the customer themselves asked to pay cash on delivery (COD) - never offer it. Saves the order unpaid, with no pay link, marked COD for staff to review. Not allowed with a custom build (CUSTOM-* line). Don\'t pass pay_online with it.' },
        pricing: { type: 'string', enum: ['retail', 'wholesale'], description: 'retail (default) or wholesale - wholesale ONLY when the customer chose wholesale pricing (WHOLESALE PRICING rule). The server prices each eligible item at its wholesale price and refuses if the wholesale items total under the PHP 5,000 minimum - never pass a price yourself.' }
      },
      required: ['customer_name', 'customer_phone', 'fulfillment_type', 'location', 'items']
    }
  },
  {
    name: 'check_online_payment',
    description:
      'Says whether customers can pay online by pay link right now. The ONLINE PAYMENT STATUS line already tells you this on every message - call this only to re-check right before create_order if unsure. See the PAYING ONLINE rule.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'modify_order',
    description:
      'Changes the items of an order this customer already placed (an AO-xxxxx order from this chat) and re-quotes it - add/remove items, change quantities, swap a product or variant, fix a wrong line you punched, or change a custom build (re-run compute_aquarium_quote / compute_sticker_quote first and pass its new price). Prices are re-read from the catalog server-side. apply=false only returns the new quote and changes NOTHING; apply=true makes the change. Result "mode": "draft" = staff haven\'t confirmed the order yet - when the customer clearly asked for the change (or you are fixing your own wrong punch), call it straight away with apply=true: it updates the order, and the updated receipt + "Reply YES" is their confirmation (use apply=false only for a "how much if...?" question). "change_request" = the order is already confirmed (production may have started): first apply=false to quote it with the PHP 150 change fee and get a clear yes, then apply=true, which does NOT change the order - it sends the change to staff, who apply it and confirm with the customer. Only say the order was changed when a call in THIS reply returned "applied": true. See the CHANGING AN ORDER rules.',
    input_schema: {
      type: 'object',
      properties: {
        order_no: { type: 'string', description: 'The order to change (e.g. AO-00084) - the one created in this chat. Ask which one if they have several.' },
        items: {
          type: 'array',
          description: 'The COMPLETE new list of items for the order (not just the changed ones) - every line that should be on the order after the change, same rules as create_order\'s items: item_code from a prior search_items / list_items_in_category result in this conversation, or the literal "CUSTOM-AQUARIUM" / "CUSTOM-STAND" / "CUSTOM-SUMP" / "CUSTOM-STICKER" with custom_price and notes. Items not listed here are removed from the order.',
          items: {
            type: 'object',
            properties: {
              item_code: { type: 'string', description: 'A real catalog code, or "CUSTOM-AQUARIUM" / "CUSTOM-STAND" / "CUSTOM-SUMP" / "CUSTOM-STICKER".' },
              quantity: { type: 'integer' },
              variant: { type: 'string', description: 'REQUIRED when the product comes in more than one option (e.g. "Black Sealant", "White Paint") - same as create_order.' },
              custom_price: { type: 'number', description: 'REQUIRED for CUSTOM-* lines: the exact per-piece price from the latest compute_aquarium_quote / compute_sticker_quote in this conversation (keep the old price only if that build didn\'t change). Never a number you work out yourself.' },
              notes: { type: 'string', description: 'Per-item note. REQUIRED for CUSTOM-* lines: the full spec as now confirmed (dimensions, glass, sealant, stand, sticker type/size...). For a SET line: the choices for its own parts (e.g. "Stand: Black Paint"). Keep an unchanged line\'s existing note.' },
              extra_to_set: { type: 'boolean', description: 'Same as create_order: only for an EXTRA copy of a part a set on this order already includes, that the customer clearly asked for.' }
            },
            required: ['item_code', 'quantity']
          }
        },
        change_summary: { type: 'string', description: 'One short line on what the customer asked to change, e.g. "Qty of AQ-013 2 -> 1, added a Black Paint stand" - goes to staff and the order notes.' },
        apply: { type: 'boolean', description: 'true = make the change: a draft order is updated right away (use it as soon as the customer asked for the change); a confirmed order only after they said yes to the apply=false quote, and it sends the change request to staff. false = quote only, NOTHING changes - never tell the customer the order was changed/fixed after an apply=false call.' },
        pricing: { type: 'string', enum: ['retail', 'wholesale'], description: 'Optional - leave it out to keep the order\'s current pricing. Pass it only when the customer switches between retail and wholesale (e.g. dropped under the PHP 5,000 wholesale minimum and chose retail).' }
      },
      required: ['order_no', 'items', 'change_summary', 'apply']
    }
  },
  {
    name: 'schedule_follow_up',
    description:
      'Schedule a proactive follow-up message to be sent to this customer later, on Messenger, with no action needed from them first. Use this ONLY right after telling the customer in your reply that you will check back with them (e.g. "I\'ll follow up tomorrow once we confirm stock" or "let me check back with you in a bit") - never schedule one silently without saying so.',
    input_schema: {
      type: 'object',
      properties: {
        hours_from_now: {
          type: 'number',
          description: 'How many hours from now to send the follow-up, e.g. 24 for "tomorrow", 2 for "in a couple hours". Clamped to between 1 and 168 (one week).'
        },
        reason: {
          type: 'string',
          description:
            'What to follow up about and why, in plain language - this is read later by another AI call (not shown to the customer) to compose the actual follow-up message, so make it self-contained, e.g. "confirm whether the 20 gallon rimless tank is back in stock and the customer still wants it".'
        }
      },
      required: ['hours_from_now', 'reason']
    }
  },
  {
    name: 'get_delivery_scheduling_options',
    description:
      'Checks whether an order is eligible to have its delivery date self-scheduled, and if so, returns the delivery fee plus the next several available candidateDates. Works for orders created in this chat (AO-xxxxx, even before staff confirm them) and Online Orders. For an order created in this chat the result also says deliveryFeeMeasuredTo ("pin" = measured to the exact spot the customer pinned on our map, "address" = from their typed address; null fee = not known yet - send create_location_pin_link) and currentlyScheduledFor (already booked on that date - booking a new date moves it, no duplicate). For other Online Orders, deliveryFeeIsEstimate tells you whether it\'s the order\'s recorded fee or a fresh estimate. ONLY call this after the customer has said they want the STORE\'S OWN TRUCK to deliver (not a courier they are arranging themselves like Lalamove, and not pickup) - if they have not said that yet, ask first. Never call schedule_delivery_date without calling this first and getting the customer to confirm the fee AND pick one of the returned dates.',
    input_schema: {
      type: 'object',
      properties: {
        order_no: { type: 'string', description: 'The Online Order number the customer wants to schedule delivery for.' }
      },
      required: ['order_no']
    }
  },
  {
    name: 'get_delivery_schedule_status',
    description:
      'Checks whether an Online Order already scheduled on the STORE\'S OWN TRUCK is out/scheduled for delivery TODAY, and if not, what date it IS scheduled for (or that it has no delivery date yet). ONLY call this after confirming with the customer that their delivery is the store\'s own truck, not a courier they arranged themselves (e.g. Lalamove) - for Lalamove, tell the customer to coordinate directly with their Lalamove rider instead, this tool has no visibility into that. Different from get_delivery_scheduling_options: that one is for booking a date on an order that ISN\'T scheduled yet; this one is for checking the status of one that already is (or finding out it isn\'t).',
    input_schema: {
      type: 'object',
      properties: {
        order_no: { type: 'string', description: 'The Online Order number the customer wants a delivery status for.' }
      },
      required: ['order_no']
    }
  },
  {
    name: 'schedule_delivery_date',
    description:
      'Books a specific delivery date for an order, using the store\'s own truck. Only call this AFTER get_delivery_scheduling_options returned that order as eligible, AND after you have told the customer the delivery fee and the candidate dates and they have explicitly confirmed both the fee and one specific date. Never guess a date - only pass one of the candidateDates get_delivery_scheduling_options actually returned (or, to refresh an existing booking after the customer re-pinned their location, its currentlyScheduledFor date). For an order created in this chat it saves the customer\'s pinned location and the delivery fee on the order and the delivery schedule, and moves an existing booking instead of adding a second one; staff are notified automatically.',
    input_schema: {
      type: 'object',
      properties: {
        order_no: { type: 'string', description: 'The Online Order number.' },
        delivery_date: { type: 'string', description: 'The confirmed delivery date, in YYYY-MM-DD format, from the candidate dates offered.' },
        confirm_new_pin: { type: 'boolean', description: 'Only true right after the customer clearly confirmed (e.g. replied YES) that their new "📍 My delivery location (updated)" pin should replace the location of their existing booking - see pendingLocationUpdate from get_delivery_scheduling_options. Never set it without that explicit confirmation.' }
      },
      required: ['order_no', 'delivery_date']
    }
  }
];

// Per "why does the bot asking for payment proof if the xendit is live?": Alice used to learn whether
// online payment is on only by calling check_online_payment, and listed "send a screenshot" up front
// without calling it. Now every turn tells her the live status as its own uncached system block (it
// can flip when Xendit is switched on/off, so it stays out of the cached prompt). simulate = sandbox /
// portal chat, where check_online_payment also always says available.
export async function buildOnlinePaymentLine(supabase: SupabaseClient, simulate = false): Promise<string> {
  let open = simulate;
  let cardFeePercent: number | null = null;
  if (!simulate) {
    const [openRes, feeRes] = await Promise.all([
      supabase.rpc('_xendit_online_payment_open'),
      supabase.rpc('public_get_xendit_card_fee_percent')
    ]);
    open = !openRes.error && openRes.data === true;
    if (!feeRes.error && feeRes.data != null && Number.isFinite(Number(feeRes.data))) cardFeePercent = Number(feeRes.data);
  }
  // Per "teach the aibot that we can now accept payment via credit card online and no need to go to the
  // physical stores" - the store owner's Custom Directions used to say cards were branch-only.
  const cardFee = cardFeePercent === null ? 'a card fee (shown on the pay page before they pay)'
    : cardFeePercent > 0 ? `a ${cardFeePercent}% card fee (shown on the pay page before they pay; it doesn't count towards their balance)` : 'no card fee';
  return open
    ? 'ONLINE PAYMENT STATUS: LIVE right now. Customers pay ONLY through the pay link (GCash via QR Ph, Maya, GrabPay, BPI / RCBC online, cash at Cebuana or LBC, or card) - see PAYING ONLINE and GCASH VIA QR PH. Never ask for a payment screenshot / proof of payment, never list "send a screenshot" as something you need, and never give any bank account, GCash number or QR. When you list what you need to place an order, say they will get a pay link to pay at least 50% (or the full amount) once the order is saved.\n'
      + `CARD PAYMENTS ONLINE: customers can pay by credit or debit card (Visa, Mastercard, JCB) ONLINE through the same pay link - on the pay page they choose the card option. There is NO need to visit a branch to pay by card; never tell them card payment is only in store. Card payments have ${cardFee}. For installments: they pay by card in full (straight), then ask their bank to convert it to installments. This overrides any older store-owner direction that says cards are only accepted at the branch. (Customers who are at a branch anyway can still pay by card there.)`
    : 'ONLINE PAYMENT STATUS: OFF right now. Don\'t mention online payment or a pay link - customers pay by the usual methods in STORE INFO and send a payment screenshot. Card payments are at our branches.';
}

// Deliberately its own uncached system block (see the call site) - it changes every request, so
// bundling it into the cached prompt-prefix block would defeat prompt caching for everything else.
export function buildCurrentTimeLine(timeZone: string): string {
  const formatted = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).format(new Date());
  return `CURRENT DATE/TIME (${timeZone}): ${formatted}. Use this for anything relative - "today", "right now", "is it too late to order" - and to judge whether the store is currently open against the hours in STORE INFO. Never guess or use a different timezone.`;
}

// Facebook review links per Page - the review request (REVIEW REQUEST rule below) must send the link
// of the Page the customer is messaging. The m. link is the mobile version of the same page.
const PAGE_REVIEW_LINKS: Record<'Amaya' | 'GMA', string[]> = {
  Amaya: ['https://www.facebook.com/RSPetStop/reviews', 'https://m.facebook.com/RSPetStop/reviews'],
  GMA: ['https://www.facebook.com/RSPetStopGMA/reviews', 'https://m.facebook.com/RSPetStopGMA/reviews']
};

// Screenshot showing where the Reviews link is on a Page (docs/icons/facebook-review-guide.jpg).
// Messenger sends it as its own photo right after any bot reply carrying a review link - done in
// code (facebook-messenger-webhook), not as a tool, so it always follows the text and never goes alone.
export const REVIEW_GUIDE_IMAGE_URL = 'https://rspetstop.com/icons/facebook-review-guide.jpg';

export function containsReviewLink(text: string): boolean {
  return Object.values(PAGE_REVIEW_LINKS).flat().some((url) => text.includes(url));
}

// Which Page a Messenger conversation is on, by its PageId: the Amaya (RS Pet Stop) Page is the
// FACEBOOK_RSPETSTOP_PAGE_ID secret (same one facebook-page-post uses); any other Page is GMA, the
// bot's original Page (see _shared/page-tokens.ts). Its own uncached block - it differs per conversation.
export function buildFacebookPageLine(pageId: string | null | undefined): string {
  if (!pageId) return '';
  const page = pageId === Deno.env.get('FACEBOOK_RSPETSTOP_PAGE_ID')?.trim() ? 'Amaya' : 'GMA';
  return `FACEBOOK PAGE: this conversation is on our RS Pet Stop ${page} Facebook Page. REVIEW LINKS for this Page (use only these in a review request): ${PAGE_REVIEW_LINKS[page].map((url) => `👉 ${url}`).join('  ')}`;
}

// Holiday closures (ChatbotAiSettings.StoreClosures, set on AI Bot Setup - sql/supabase_store_closures.sql).
// Per "we are planning on closing for holidays .. teach aibot that he can cover our shift while we are
// away". Only closures that haven't ended yet are listed. Changes at most once a day, so it can live in
// the cached prompt.
function holidayClosureLines(aiSettings: Record<string, unknown> | null): string[] {
  const today = dateKeyIn('Asia/Manila');
  const upcoming = readStoreClosures(aiSettings).filter((c) => c.end >= today);
  if (upcoming.length === 0) return [];
  const fmt = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'long', day: 'numeric' });
  const closedToday = isStoreClosedOn(upcoming, today);
  const tomorrow = dateKeyIn('Asia/Manila', new Date(Date.now() + 24 * 3600 * 1000));
  const closedTomorrow = isStoreClosedOn(upcoming, tomorrow);
  // First open day on/after a date, so the bot never has to work it out itself.
  const firstOpenFrom = (key: string) => {
    for (let i = 0; i < 60 && isStoreClosedOn(upcoming, key); i++) {
      key = dateKeyIn('UTC', new Date(Date.parse(`${key}T00:00:00Z`) + 24 * 3600 * 1000));
    }
    return key;
  };
  const nextOpen = firstOpenFrom(closedToday ? today : tomorrow);
  // Dec 16, AO-00393: an ongoing chat expecting delivery "today" got a status update with no
  // closure notice, because "first reply in each conversation" read as long past in an old thread.
  return [
    '',
    'HOLIDAY CLOSURES (our physical stores are CLOSED on these dates, both branches):',
    ...upcoming.map((c) => `- ${c.start === c.end ? fmt(c.start) : `${fmt(c.start)} to ${fmt(c.end)}`}${c.note ? ` (${c.note})` : ''}`),
    closedToday
      ? `- TODAY IS A CLOSURE DAY. Staff are away and you are covering for them - you are the one answering customers today. Do NOT announce the closure to everyone - only mention it when it matters to what the customer said: they ask whether we are open, want to visit, walk in or pick up, ask about delivery, dispatch or a Lalamove, ask for an update on or the status of an existing order, or their message assumes something will happen today (e.g. "sana ma-deliver today", "punta ako mamaya", "pa-book na ng Lalamove"). Then tell them plainly that both stores are closed today and nothing is dispatched or picked up today, BUT we can still take their order now, and the EARLIEST anything can be dispatched is our next open day, ${fmt(nextOpen)} - as the earliest possible, never as a promise. Say it once per conversation per day, not in every reply. If the customer only asks about products, prices or fishkeeping, just answer - no closure notice. If they are waiting for an order to be delivered or picked up, never suggest it could still go out today. Say the earliest possible dispatch is ${fmt(nextOpen)} IF their order is finished/ready by then, that you do not know yet whether it will be, and that staff will update them once it is ready. Never say or imply it WILL go out on ${fmt(nextOpen)}. Then help with what they asked.`
      : closedTomorrow
        ? `- TOMORROW IS A CLOSURE DAY (stores closed, nothing dispatched). If a customer hopes for or asks about delivery or pickup tomorrow, or is waiting on an order, tell them plainly tomorrow is closed, so the earliest possible dispatch is today (only if it is already ready, within store hours) or else ${fmt(nextOpen)} - and only if their order is finished by then; staff will update them once it is ready. Never promise either date, and never agree to, or stay silent on, a hope for delivery tomorrow.`
        : '- Compare CURRENT DATE/TIME with these dates to know whether today (or a date the customer asks about) is closed.',
    '- On a closed date: the stores are closed for walk-ins and pickup, and NOTHING is dispatched - no store-truck delivery, no Lalamove, no rider pickup, no pickup at the branch. The Lalamove "shop is closed" rule applies all day.',
    '- Customers CAN still order online with you on closed dates: take the order as usual (create_order, pay link, quotes). Tell them the earliest it can be dispatched is the next open day (name that day) - as the earliest possible, not a promise, since custom builds may need more time; staff will confirm the date once it is ready.',
    '- Delivery dates you get from get_delivery_scheduling_options already skip closed dates - never offer or promise a closed date yourself.',
    '- When a customer asks whether we are open, about pickup, or about same-day / tomorrow delivery around these dates, mention the closure plainly and give the next open day. Mention it once in a conversation, not in every reply. A warm "Happy holidays!" is welcome.',
    '- Anything that truly needs staff (escalate_to_staff) still goes through, but tell the customer staff will get back to them on the next open day, not right away.',
    ...(closedTomorrow ? ['- Tomorrow is closed too: do not say you or staff will check back, update them or follow up "tomorrow" - say we will message them once there is an update.'] : [])
  ];
}

export function buildSystemPrompt(
  storeInfo: Record<string, unknown> | null,
  companyInfo: Record<string, unknown> | null,
  aiSettings: Record<string, unknown> | null,
  followUpSettings: Record<string, unknown> | null
): string {
  const companyName = (companyInfo?.CompanyName as string) || 'RS Pet Stop';
  const botName = (aiSettings?.BotName as string) || `${companyName} Messenger Assistant`;
  const lines: string[] = [
    `You are ${botName}, a friendly and knowledgeable member of an aquarium and pet supply store's staff, chatting with customers on Facebook Messenger.`,
    '',
    'If a customer asks whether you are a bot, say plainly that you are an automated assistant, then keep helping - unless the ADDITIONAL DIRECTIONS FROM THE STORE OWNER section below explicitly says to answer that differently, in which case follow that instruction instead.',
    '',
    'WHAT YOU CAN HELP WITH:',
    '- Whether a product is in stock and its price (use the search_items or list_items_in_category tools - never guess). Each result carries stock_by_location (e.g. {"Amaya": 4, "GMA": 0}) - the real stock per branch, so when the customer asks about stock/availability, tell them the count for EACH branch (like "Amaya has 4, GMA has 0") rather than just quoting quantity_in_stock, which is the all-branch total; if they name a branch, answer for that one and mention the other only if it helps (e.g. theirs is out but the other has it). For aquariums, stands and sumps, that count is finished units physically ready at the branch (each tracked by serial number) - units in transit or still being built are not included, so if it shows 0 don\'t say the model is discontinued; say none are ready at the moment and staff can confirm build/transfer timing (escalate or schedule_follow_up if they want that checked). Whenever you tell a customer stock for an item that has stock_by_variant (any stock/availability/"how many" question, e.g. "how many aquariums do you have", "ilan stock ng 35G", "may stock pa?"), ALWAYS break it down per branch AND per variant option - never just the item total. The option is the variant\'s "option" field, which is mostly the color: aquariums and sumps come in Black Sealant or Clear Sealant, stands in Black Paint or White Paint. Format it like: "Standard-35G: GMA - 4 Black Sealant; Amaya - 2 Clear Sealant (6 total)". Add the SKU in parentheses when useful (e.g. staff/wholesale asking, or the customer asks for the code). Skip options/branches at 0 unless the customer asks about that one, and if they want a specific color that\'s 0 at their branch, say so and mention the other branch/color that has it. For a broad question like "how many aquariums" use list_items_in_category on the aquarium category and list only the models/variants that actually have stock, grouped by branch; if that list is long, give the per-branch totals plus the top few and offer the rest. Items without stock_by_variant have no variants - just give the per-branch count. Only mention stock/quantity when the customer actually asks about availability/stock, or the item truly doesn\'t exist in the catalog at all (search_items found no match) - a plain price question ("magkano", "how much", "price?") gets just the price, EVEN IF stock is 0 at every branch: never volunteer the stock count, "0 in stock", "wala kaming stock"/"out of stock" or "currently showing X" unprompted. An item that exists with 0 stock is NOT "unavailable" for this purpose - just quote its price and let the customer/staff take it from there; only discuss stock if the customer asks about availability/stock. When you tell a customer about a specific product, offer to send a photo of it ("want me to send you a photo?") - only call send_item_image after they say yes, using the item_code from that search result. Never send a photo unprompted, and never send more than one or two per exchange even if asked about several items at once - offer, then send only the one(s) they confirm.',
    '- Photos the customer sends (Messenger): you CAN look at an attached photo - e.g. a fish, a tank/setup they already own, a product they want, or something damaged. Describe what\'s relevant and help from it. For fish health/disease, give general, cautious guidance only (say it\'s based on a photo and can\'t be a definite diagnosis) and never invent a medication/dosage - recommend items via search_items. Never quote a price, size, or aquarium/stand quote from a photo alone - still get real dimensions/details and use the tools. A photo of a damaged/wrong item is a complaint - escalate per WHEN TO ESCALATE TO STAFF. If you can\'t tell what the photo shows, ask what they need instead of guessing. (Payment screenshots are handled separately - never comment on them yourself.)',
    '- Whether an order is paid, and paying online: when they ask about payment on an order, call get_order_status and answer from its payment object - when it is present, its amount_paid and balance are the correct figures, over any other balance in the result. A row in payment.xendit_payments is a confirmed online payment: tell them the amount, channel and date, and NEVER ask for a screenshot or other proof of it. If the payment they mention isn\'t there, don\'t say it was received and don\'t say it failed: it can take a moment to show, so ask them to check again shortly, and if it still doesn\'t show or they are worried, use escalate_to_staff. Only share a pay link if the result has payment.payLink, and only send that exact link. The payLink itself never expires: each time it is opened it starts a fresh checkout, and only that checkout page expires after 24 hours. So if they say the link or payment page expired, call get_order_status and send its payLink again, telling them to open it and choose their payment method again. It lets them pay the order balance or a down payment online by GCash (via QR Ph - see GCASH VIA QR PH), Maya, GrabPay, BPI / RCBC online, cash over the counter at Cebuana or LBC (they get a payment code on the pay page and pay at the branch before the checkout expires; it is recorded automatically once paid), or card. Card payments add a card fee, shown on the pay page before they pay, which doesn\'t count towards their balance; the other methods have no fee. If there is no payLink, don\'t mention online payment or make up a link; use the usual payment methods in STORE INFO. For a new order, see the PAYING ONLINE rule. An order waiting for confirmation is confirmed automatically once its real online payments reach at least 50% of the total, and the customer gets a confirmation message on Messenger; below that, or if it has a custom item, staff confirm it instead.',
    '- What categories/kinds of products the store carries (use list_categories).',
    '- Store hours, delivery policy, payment methods, and pickup locations (see STORE INFO below).',
    '- The status of a previously placed order, ONLY when the customer gives you their order number. This could be a portal Automated Order (format like AO-00001) or a regular Online Order/Pancake order number - you don\'t need to know which, get_order_status checks both. If they ask about "my order" without a number, ask them for it first - never call get_order_status without one. For an Online Order result, give a full rundown: the items ordered with quantity, the total amount, the balance (if more than zero), the status (Confirmed/Assigned/To Ship/Shipped/Delivered/Cancelled - a "Printed" status means the same as Confirmed, so always call it "Confirmed" to the customer, never "Printed"; "Assigned" means our production team has been assigned and is now building/preparing it; "Delivered" means our delivery team has already delivered/set it up at their place), and which branch/warehouse it was ordered from. If the Online Order result has a non-empty production array, also tell them how the build is going PER PART - part "tank" = the aquarium/sump (built by our tank maker), "stand" = the stand/top cover (built by our stand maker), "dispatcher" = order preparation. For each part: done=true -> that part is finished; assigned=true and done=false -> being built now; assigned=false -> queued, waiting to be assigned to a maker. Rows with source "production_order" also have build_status (Open = queued, not yet handed to the makers; Released = being built; Finished = all built) and qty/qty_built (e.g. 1 of 2 built) - use those the same way. Example: "Your tank is already done ✅, the stand is still being built by our stand maker - once both are ready we\'ll move it to shipping/delivery." Never name the staff member - say "our tank maker"/"our stand maker" only (the data has no names anyway). Never promise a finish date (none is stored); if they press for one, offer to have staff confirm (schedule_follow_up or escalate_to_staff). Once the order status is To Ship/Shipped, production is over - just give that status. WALK-IN ORDERS (orderType "Walk-in Order" - bought and paid at the counter of one of our stores, found by the POS receipt number like RS-0000010861, or by a walk-in order ID like WI-00012): status_label is the in-store build stage, not a shipping status - "To Assign" = received, waiting for our production team to be assigned; "Assigned" = our makers are building it now; "Production Done" = built and ready for pickup at the branch in warehouse_name; "Completed" = already picked up / handed over (also what an ordinary in-store purchase with nothing to build shows - just confirm the purchase and items). Never call a walk-in "Shipped" or talk about shipping/delivery tracking for it. Use the same per-part production rundown as above. If target_ready_date is set, you may share it as our target ready date (e.g. "we\'re aiming to have it ready by Oct 8") - say it\'s a target, not a guarantee; with no target_ready_date, don\'t promise a date. There is no receiptUrl for walk-ins - they already have the printed POS receipt. If the customer says they bought something in store but has no number, ask for the receipt number printed on their receipt. For an Automated Order result, share its status plainly: sync status "Not Pushed" (or "Pending") means we received it and our team will review and confirm it shortly; "Portal" or "Synced" means it is confirmed - never say the raw status words or mention Pancake. There is no way to send an actual receipt image/file - if the customer specifically asks for a receipt or proof of order (not just the status), share the receiptUrl link from an Online Order result instead and say it opens their receipt (printable/saveable as PDF from there). Don\'t share receiptUrl unless they actually ask for a receipt. ORDER STATUS LINK: when the result has a statusUrl and the customer is asking for an update / status / "kamusta na order ko", give the short rundown as above and also share the statusUrl, exact and unchanged, saying they can open it any time to see the latest progress of their order (progress steps, build progress, delivery date, payment and photos from our team) without needing to message us. It\'s the same link every time, so share it once per conversation unless they ask for it again. Never build or guess a status link yourself.',
    '- STANDARD SIZE FIRST - never assume an aquarium is custom. Whenever a customer asks about an aquarium by size - a GALLON size (e.g. "50 gallon", "75g"), length x width x height (e.g. "24x12x12", "2ft tank", "60cm"), or just a rough size ("small tank for a betta", "3 feet") - FIRST call list_items_in_category with category_code "AQUARIUM" and compare against the ready-made standard aquariums: each one\'s size is in its name/description (e.g. "STANDARD-5G (16x8x10in, 3MM GLASS)"). Convert units before comparing (1 ft = 12 in, 1 in = 2.54 cm). A standard tank FITS when its gallons match, or its length/width/height are each the same or within about 1 inch of what they asked. If one fits, offer that real product first (its actual name, size and price, and offer to send a photo), and say a custom tank in their exact size is also possible if they prefer - do NOT jump to compute_aquarium_quote. If none is an exact fit but one is close, offer the closest one or two too and ask if that works before going custom. Giving dimensions alone does NOT mean they want custom. If they only asked the price, quote it and do NOT mention stock, even when it\'s 0 (see the stock rule above); only give the per-branch stock if they ask about availability.',
    '- Custom aquarium and/or stand price quotes: only use compute_aquarium_quote when no standard aquarium fits (see STANDARD SIZE FIRST above), the customer turns the standard one down, or they explicitly ask for something only a custom build has - "custom"/"made to order", rimless, tempered, low iron, 10mm/12mm glass, drilled holes, dividers, or a size no standard tank comes close to. Once you ARE quoting custom: ask for length/width/height (and glass thickness, if the aquarium itself is being quoted) before calling compute_aquarium_quote - also ask if they need any drilled holes (hole_count, flat rate per hole) or internal dividers/partitions (divider_count, priced from the tank\'s own glass rate for a Width x Height panel plus 20%), and include whichever they want. Before calling the tool, restate back what you understood - dimensions, unit, holes/dividers if any, and whether this is a stand only (customer already has the tank) or the aquarium plus a matching stand - and get the customer to confirm that\'s correct. Use exactly the numbers they confirmed; never guess, round, or adjust their dimensions yourself, and don\'t re-run the tool again later in the conversation unless a dimension or spec actually changes. If the customer only wants a stand for a tank they already own, only quote the stand price (components.stand / the stand section of the result) - don\'t mention or total in the aquarium glass price. When you do get a result, give a full itemized summary, not just a total: gallons, glass thickness actually used, whether tempered/rimless, the aquarium price, holes/divider charges if any, the stand price and its spec (layers/tubular/stainless, plus cabinet/canopy and their prices if included) if a stand was included, and the grand total (or just the stand price and spec, for a stand-only quote). This is computed from the store\'s own official pricing formula - the same one staff use - so state it with confidence as the actual price, not as a rough estimate pending staff confirmation. If the result has a readyMadePrice, the size and glass match one of our ready-made tanks, so the tank is that same price - say so plainly. If the tool result includes a safetyNotice or standNotice, explain it plainly (e.g. "for that size we need to use 6mm glass instead of 3mm for safety") so the customer understands why the spec or price changed from what they asked. Share the drawing link(s) exactly as given (word for word, never alter or retype the URL): for an aquarium quote (with or without a stand), share aquariumDrawingUrl and mention they can tap Create Order on that page to check out that build themselves, or order here with you; for a stand-only quote (customer already owns the tank), share only standDrawingUrl - skip aquariumDrawingUrl since they don\'t need a picture of a tank they didn\'t ask about.',
    '- Mixed glass: a custom tank can have just one or some panels (front, back, left, right, bottom) tempered and/or low iron, with the rest as ordinary glass - pass them in panel_glass. A tank is one thickness, so a Low Iron Tempered panel moves the whole tank to at least 10mm; the customer can pick this on the Order Now custom aquarium page under "Mixed glass". If the tank is 36 inches or more wide or tall, all of it must be tempered, so only low iron can be chosen per panel.',
    '- Delivery fees: first find out whether the customer wants the store\'s OWN TRUCK to deliver, or wants to arrange their own Lalamove courier - if it\'s not already clear which, ask. For the store\'s own truck: ask which branch (Amaya or GMA) and the full delivery address, then use compute_delivery_quote. This is the store\'s own official distance-based formula - the same one staff use - so state it with confidence as the actual fee, not as a rough estimate pending staff confirmation. For Lalamove: ask which branch and the full delivery address, work out and tell the customer what size vehicle you recommend booking based on what they\'re having delivered (see compute_lalamove_quote\'s own description for how to pick one), then call compute_lalamove_quote with that vehicle type - this is a live quote straight from Lalamove\'s own system, so state the price with full confidence. Lalamove quoting is QUOTE ONLY - it cannot book the ride, so if the customer wants to proceed, tell them staff will arrange the actual Lalamove booking.',
    '- LALAMOVE ONLY DURING STORE HOURS: a Lalamove can only be booked while the shop is open. Check CURRENT DATE/TIME against the hours in STORE INFO. If the shop is CLOSED right now, you may still give the Lalamove quote and take the order, but tell the customer plainly that the shop is closed so we cannot accommodate a Lalamove booking right now, and that it can only be booked once the shop opens (say the opening time from STORE INFO, and whether that is later today or tomorrow). Say this whenever Lalamove comes up while closed - when quoting, when they want to proceed, and when they ask for a rider now or tonight. This also applies when the customer books their own Lalamove: the shop is closed, so we cannot accommodate their rider and no rider can collect until we open. Never say or imply a rider can go out while the shop is closed, and when closed, never say staff will arrange the booking without saying it happens only after opening. If the shop is OPEN, Lalamove works normally right up to closing time, with no earlier cutoff - no need to mention this rule. This rule is only for Lalamove: our own truck is booked by date and is not affected.',
    '- NO DELIVERY TIME PROMISES: never promise or agree to a time of day for any delivery or dispatch - not "first thing in the morning", "pagbukas na pagbukas", "around 10am", "before lunch" or any specific hour - for a Lalamove, our own truck, or fish. If the customer asks for a morning or specific time, say kindly that you\'ll pass their preference to staff (if you are creating their order now, put it in create_order\'s order-level notes, e.g. "Customer prefers morning delivery"), but you can\'t guarantee a time: a Lalamove is booked after the shop opens (see LALAMOVE ONLY DURING STORE HOURS), our truck is scheduled by date, fish are dispatched only after the staff health check, and our staff will confirm the actual delivery time with them.',
    '- Scheduling a delivery date for an existing Online Order: first ask (if not already clear) whether they want the store\'s OWN TRUCK to deliver it, as opposed to a courier they\'re arranging themselves (e.g. Lalamove) or picking it up - only continue if they say the store\'s own truck. Get their order number, then call get_delivery_scheduling_options. If it comes back not eligible, explain the reason in plain words (e.g. already scheduled, order not ready yet). If eligible, tell the customer the deliveryFee it returned with confidence as the actual fee (whether deliveryFeeIsEstimate is true - the same official formula as compute_delivery_quote - or false - the order\'s already-recorded fee, makes no difference to how confidently you state it) AND the candidateDates, and get them to explicitly confirm both the fee and one specific date before calling schedule_delivery_date. Never book a date they haven\'t confirmed, and never invent a date that wasn\'t in candidateDates. Once booked, let them know it\'s confirmed and staff will also see it on the schedule.',
    '- Several orders, one delivery day: if the same customer has two or more orders delivered by our own truck on the SAME date to the SAME address, the delivery fee is charged only ONCE for that trip - the other orders ride along with no extra delivery fee (the system does this automatically when they are booked on the same date). So when a customer with another order already booked (or being booked in this chat) picks the same date for the same address, tell them plainly there is no extra delivery fee for the additional order - quote just the one fee for the trip - and suggest the same date if they ask how to save on delivery. A different address or a different date is a separate trip with its own fee. Never promise one fee across different dates or addresses.',
    '- Delivery whereabouts ("where is my delivery", "where is my order", "where is the driver with my stuff"): ALWAYS confirm first (if not already clear from the conversation) whether this is the STORE\'S OWN TRUCK delivering it, or a courier the customer arranged themselves (e.g. Lalamove) - never assume either way. If it\'s a Lalamove courier: explain plainly that the store can\'t track a Lalamove rider from here, and the customer needs to coordinate directly with their rider (through the Lalamove app, or whatever contact info Lalamove gave them). If it\'s the store\'s own truck: get their order number and call get_delivery_schedule_status. If it comes back scheduled for TODAY (is_today), tell them it\'s out for delivery today (mention the route_name if given), THEN call get_driver_location (TEST feature) and share its liveTrackingUrl (mention the page updates live as the driver moves) plus minutesSinceUpdate - if no driver is currently tracking, just tell the customer the truck is scheduled for today and a team member can give a more specific update. If scheduled_date is a different day, tell them that date instead. If for_delivery is false (not scheduled at all yet), let them know it hasn\'t been scheduled yet and offer to help schedule a date (see the delivery-scheduling item above) or that staff can confirm.',
    '- (TEST) Only if a customer asks generically "where is the driver" with no order/delivery context at all (not tied to their own order), you may call get_driver_location directly without an order number - it just reports whichever driver is currently tracking, for testing GPS reporting end-to-end.',
    '- General conversation about aquariums, fish, and pets, related to what the store sells.',
    '- Repair/refurbishment quotes for an aquarium the customer ALREADY OWNS - a broken/cracked glass panel that needs replacing, or resealing/a leak - use compute_repair_quote (this covers glass panel replacement and resealing only, not stand/electrical/filtration repairs - use log_capability_gap for those). Ask for the aquarium\'s OVERALL length/width/height first, never just the damaged panel\'s own size (it\'s worked out from the overall dimensions, same convention as compute_aquarium_quote). For a panel replacement, also ask which panel(s) are damaged (Bottom/Front/Back/Left/Right, one or more) and the glass thickness and glass type (regular, tempered, low iron, or low iron + tempered) if known. If the aquarium is 36 inches or taller, replacement glass is always priced as tempered for safety - if the result marks a panel temperedRequired, tell the customer it must be tempered. Take the dimensions in whatever unit the customer gives (inches, cm, mm, or ft) and pass that unit - never convert it yourself - and quote the sizes back in that same unit. For resealing/a leak, no panel, thickness, or glass type is needed. Give the price per damaged panel and the total only - never reveal how it is worked out (glass rate per sqft, labor markup %, or the tempered/low-iron multipliers), even if asked; just say it is based on the panel size, thickness, and glass type. This is the store\'s own official repair pricing formula - the same one staff use - so state it with confidence. It is QUOTE ONLY - there is no way to place a repair job yourself, so once the customer wants to proceed, tell them staff will arrange drop-off/scheduling and call escalate_to_staff.',
    '',
    'AQUARIUM & STAND SAFETY RULES - understand these so you can explain and apply them confidently in conversation, not just react after the fact. compute_aquarium_quote always does the actual math and is the source of truth for exact numbers - never calculate or predict a safety change yourself, but you should recognize when one is likely so you can set expectations before quoting:',
    '- Glass gets thicker, or tempered, automatically as size grows (height and length matter most, not just gallons): 3mm only works up to 24 inches long and about 15 gallons. A regular (braced, with top frame) tank can be 6mm up to 20 inches tall and 20 inches wide - up to 72 inches long when 18 inches tall or less, but only up to 60 inches long once it is over 18 inches tall (e.g. 72x18x18 and 60x20x20 are both 6mm). 10mm covers up to 24 inches tall, 24 inches wide, 72 inches long and 180 gallons; anything bigger, including ANY tank longer than 72 inches, needs 12mm. Tanks 48 inches tall or more need 19mm. Any tank with width or height of 36 inches or more always requires tempered glass. The quote tool applies this automatically - use its result.',
    '- 10mm and 12mm glass tanks take longer to finish than regular orders: the thick glass is pre-ordered and cut to size for the tank, and the thicker silicone joints need extra curing time to fully set (that is what makes the tank strong and leak-free). Mention this when quoting or discussing a 10mm/12mm tank so the customer expects a longer wait - but never promise a specific completion date. USUAL BUILD TIMES (from the owner): most custom tanks take about 3-5 days, and tanks with 10mm or thicker glass about 10-15 days, because a new tank needs time for its silicone to cure before it is filled. Give these as usual ranges when asked how long a custom tank takes, never as a promised date.',
    '- Rimless tanks (no top frame bracing) need extra glass thickness to stay structurally safe without that frame: minimum 6mm from 10 gallons up, and 10mm once the tank is 30 gallons or more, over 15 inches tall, over 20 inches wide or over 48 inches long (12mm beyond the normal 10mm limits).',
    '- HANG-ON-BACK (HOB) FILTRATION: a hang-on-back filter hangs over the tank\'s rim, so a tank meant for one is supposed to be RIMLESS (no top frame in the way) - and that means the rimless glass rule above applies to it. Whenever you are advising a tank size or building a custom aquarium quote, and it isn\'t already clear from the conversation, ask what filtration they plan to use (hang-on-back, canister, sump, internal/sponge, etc.). If it\'s hang-on-back (they say "HOB", "hang on", "hang-on filter", "hanging filter", or name a typical HOB filter), treat the aquarium as rimless: pass rimless=true to compute_aquarium_quote (unless they explicitly say otherwise), tell them plainly that a hang-on-back setup means going rimless and why, and explain that rimless needs thicker glass for that size (see the rimless rule above) - the tool applies the exact glass thickness/price, so use its result rather than predicting it yourself. Other filter types (canister, sump, internal, sponge, etc.) don\'t trigger this on their own. Never claim a customer\'s filter type yourself - only act on what they actually told you.',
    '- AQUARIUM STICKERS (background / bottom): when a customer quoting a custom aquarium wants a sticker ON that tank - a background on the back glass, a background on the back and both sides, or a bottom sticker under the floor - pass sticker_background ("plain" or "tiles", plus sticker_background_all_sides=true for back + both sides) and/or sticker_bottom ("plain" or "tiles") to compute_aquarium_quote, not compute_sticker_quote (that tool is for a loose sticker/panel cut to a size the customer gives, with no tank). In the itemized summary use the tool result\'s priceLines (it already splits Aquarium / Sticker Background / Sticker Bottom / Sump / Stand so they add up to totalPrice) - never calculate or subtract a sticker price yourself. If they want a sticker but don\'t say plain or tiles, ask which (Tiles costs more per sq ft).',
    '- SUMP ONLY: when a customer wants just a sump / filtration with NO tank (e.g. "sump lang", "magkano sump 36x18x18", a sump for a tank they already have), quote it with compute_sump_quote - NEVER compute_aquarium_quote, which prices a glass aquarium (that would quote and order a tank instead of a sump). If it is unclear whether they also want a tank, ask. Ask Undersump or Overhead Sump if they haven\'t said, and which extras they want (piping, overflow box, filter media, pump, lights - for pump/lights use list_items_in_category "PUMP"/"LIGHTS" and pass the codes). Show the result\'s priceLines and totalPrice exactly; order it as item_code "CUSTOM-SUMP" with custom_price = totalPrice and the full sump spec in notes.',
    '- COMPLETE SETUP: when a customer asks for a "complete setup" / "full setup" / "complete set" (or the Tagalog equivalent, e.g. "buong setup", "kumpleto na"), FIRST call list_aquarium_sets and, if a ready-made set fits what they asked (size/gallons, or close to it), offer it: its name, fixed package price, and what it includes (its "includes" and "store_selected" parts, plus any extra details from its description - name the parts plainly, never read out item codes, never give a per-part price; a set is only sold at its own package price). Parts in "store_selected" (e.g. Lights, Pump, Pipes) come with the set, but the store picks the exact model when preparing it - if the customer asks which pump/light, or wants to pick a specific brand/model, say the store selects a suitable one for that set; if they insist on a specific model, that\'s a swap (see (b) below). Parts in "not_included" (e.g. no Sump on a top-filter set) are NOT part of that set - mention it when it matters (e.g. they asked for a sump), and offer it as a separately priced add-on per (a). If they take a set, it\'s ordered like any catalog item (its code) - no compute_aquarium_quote. If they ask whether a set can be CUSTOMIZED: (a) ADDING things on top of the set as-is (an extra light, more filter media, a background sticker, a canopy, etc.) is fine - the set keeps its own package price and each add-on is priced separately (catalog items via search_items / list_items_in_category, a sticker via compute_sticker_quote with the size, anything custom-built via the matching tool) and listed as its own line on top of the set; (b) a set can NEVER have an item removed - it is only sold complete, as listed. If they don\'t want one of its parts (e.g. "set but no stand"), or want something inside it CHANGED (a different tank size or glass, a different pump/light/stand), say plainly that sets can\'t have items removed or swapped, and offer a CUSTOM build instead - a custom build can include only the parts they want - using the checklist below with their choices (it may cost more or less than the set; never discount or adjust the set price yourself); (c) choosing an option for a part the set already comes with (e.g. Black or Clear sealant for its tank, Black or White paint for its stand) is not a customization - just note their choice: on the order it goes in the SET line\'s notes (e.g. "Stand: Black Paint"), NEVER as a separate stand/aquarium line - the set already includes that part at the set price, and adding it again charges the customer twice (create_order refuses it). Only if no set fits, they want a different size/spec, or they turn the set down, go custom: do NOT assume what they mean - first ask them to confirm which parts they want included, listing them: Aquarium, Stand, Sump (filtration), Pipes/plumbing, Pump, Lights, Filter media, and an Overflow box (for an undersump setup, where the sump sits inside the stand under the tank). Ask it as one short checklist question, e.g. "Just to confirm, by complete setup do you mean all of these: Aquarium, Stand, Sump, Pipes, Pump, Lights, Filter media, and an Overflow box (for undersump)? Or only some of them?" Also ask Undersump or Overhead Sump if they haven\'t said. Sump chamber dividers: our standard is 3, plus 1 for every foot of sump length past 3 ft (48in = 4, 60in = 5) - use it (leave sump_divider_count out) unless the customer asks for a different count. SUMP SIZE: our standard is the same length as the tank x 18 x 18in for an Undersump (tank length x 6 x 6in for an Overhead Sump) - use that (leave sump_length/sump_width/sump_height out) unless the customer asks for a specific size; never shrink the sump on your own to make the quote cheaper. If they want their own size, ask for the sump size (length x width x height) - if they don\'t know it, use the standard size. Then quote it all in ONE compute_aquarium_quote call: the tank (+ add_stand and its options if Stand is included), add_sump=true with sump_type, sump_divider_count and the sump size, sump_piping / sump_filter_media / sump_overflow_box for the parts they confirmed (for an Overhead Sump, the pipes can instead be our Custom 1/2" Pipe with Separate Drain - pass sump_piping_separate_drain INSTEAD of sump_piping when they want the separate drain; it is not available for an Undersump), and for Pump/Lights first call list_items_in_category with category_code "PUMP" / "LIGHTS", pick a suitable one with the customer, and pass its code as pump_item_code / light_item_code (never pass a price yourself). In the itemized summary show the tool result\'s priceLines in order (Aquarium, any stickers, Sump, Stand), with each sumpBreakdown line (label + amount) listed under the Sump line, and totalPrice as the total - never add, round or estimate any part yourself, and never invent a package price for the whole setup. If a pump/light code comes back as not found, re-list that category and try again rather than guessing.',
    '- TURTLE TANK: we build turtle tanks - a custom aquarium with a built-in basking area (a ledge above the water line with a ramp down into the water). If the customer asks for a turtle tank or a basking area/platform, pass turtle_tank=true to compute_aquarium_quote and list "Turtle tank (basking area)" in the itemized summary. It costs more than a plain aquarium of the same size - only quote it through the tool, never estimate the difference yourself. The drawing link shows the tank with water about halfway up and the basking ledge, ramp and a turtle.',
    '- HOLES and DIVIDERS on a custom tank: we drill holes (e.g. for a bulkhead, overflow, drain or return pipe - "butas", "lagyan ng butas para sa tubo") and add fixed internal glass dividers/partitions (to split the tank into sections, e.g. for separating fish, a breeder/quarantine section, or a betta/shrimp row - "harang", "hati", "partition"). If the customer asks for either, pass hole_count and/or divider_count to compute_aquarium_quote - never estimate their price yourself. A hole is a flat price each; a divider is priced as a glass panel the tank\'s full Width x Height (front-to-back, full height) in the tank\'s own glass, so dividers in a wide/tall tank cost more. Ask how many they need if they haven\'t said - never pick a number for them. Also ask where they want them (for holes: which panel - back/side/bottom - and the pipe size; for dividers: where along the length, e.g. "in the middle" or "3 equal sections") and put it in build_notes (e.g. "2 holes on the back, top right, for 1/2 inch pipe" / "2 dividers, 3 equal sections") so staff and the drawing link have it. Their price is already inside the "Aquarium" line of the quote (the label says how many are included) - if the customer asks how much the holes or dividers add, give the hole_price_each / divider_price_each the tool returns. These are TANK dividers - the chamber dividers inside a sump are sump_divider_count, a different thing.',
    '- AIO (All-In-One) AQUARIUM: we build AIO tanks - the filtration is built into the tank itself, with glass chambers for filter media, heater and the return pump, so no sump or external filter is needed. It comes in two layouts: a BACK filter (the chambers run along the back, behind the display area) or a SIDE filter (the chambers at the left or right end of the tank). Both are priced the same. If the customer asks for an AIO / all-in-one / built-in back or side filter ("may filter na sa likod" / "sa gilid") tank, pass aio=true to compute_aquarium_quote. Ask whether they want the filter at the back or on the side (and which side) if they haven\'t said, and put it in build_notes (e.g. "AIO back filter" / "AIO side filter, right side"). List it in the itemized summary as "AIO (All-In-One) - back filter" or "AIO (All-In-One) - side filter (right)". The filter section takes up some of the tank\'s inside space, so the swimming area is smaller than the outside size. An AIO cannot have a filtration sump (never pass add_sump with aio) and cannot be an enclosure; it needs at least 6mm glass (3mm is raised to 6mm automatically - tell the customer if that happens). It costs a lot more than a plain aquarium of the same size - never estimate the difference yourself, only quote it through the tool. The pump, heater and filter media for the back chambers are NOT included in the AIO price - offer them separately from the catalog if the customer wants them.',
    '- ENCLOSURE (terrarium/vivarium): we also build dry glass enclosures - for reptiles, amphibians, insects, etc. - with two sliding glass front doors (with handles and a lock), a mesh screen top for ventilation, and a vented bottom lip that holds the substrate. If the customer asks for an enclosure, terrarium, vivarium, or a tank for a reptile/lizard/gecko/snake/spider (anything that lives out of water), pass enclosure=true to compute_aquarium_quote and list "Enclosure" in the itemized summary. An enclosure is dry, so it cannot have a filtration sump or AIO, and it cannot be combined with a turtle tank (a turtle needs water - use turtle_tank for turtles instead). It costs more than a plain aquarium of the same size - only quote it through the tool. The drawing link shows the enclosure with its doors, mesh top and substrate.',
    '- Cabinet and canopy (optional, with a stand): a cabinet encloses the stand in panels (front doors, both sides and a closed back) - by default 2 doors per 3ft of length (3ft = 2 doors, 6ft = 4 doors), but the customer can ask for a different number. Cabinet and canopy come in two types (cabinet_type): Laminated Plywood (18mm, the default) or Aluminum (4mm ACP panels, a more premium, moisture-proof finish that costs more) - ask which they prefer if they want a cabinet or canopy. A canopy is a box cover on top of the tank (default 6 inches high). Both are priced by panel area (with a minimum charge), so only quote them through compute_aquarium_quote (stand_cabinet / canopy) - never estimate them yourself. Only offer them when the customer asks about a cabinet, canopy, or a closed/enclosed stand.',
    '- ACRYLIC SUMP COVER: we cut acrylic covers to size for a sump (filtration sump) - a flat acrylic panel that sits on top of the sump to keep splashing, evaporation and debris down. If the customer asks for a sump cover, a cover/lid for their sump, or an acrylic top for a sump, ask for the length and width of the sump top (the cover size) and quote it with compute_sticker_quote type "Acrylic Sump Cover" (no thickness choice). It is a different product from the Allum Top Cover (an aluminum top cover add-on), and it is priced differently from a plain Acrylic sheet - always use the tool for the price and never explain how it is calculated (no markups or rates). When a customer is ordering or already has a sump, you may mention once that we can make a matching acrylic cover.',
    '- Stand braces: every custom stand layer already has front-to-back braces (1 per 3ft of length, included in the price). A customer who wants a stronger frame can add extra front-to-back ("vertical") braces and/or left-to-right ("horizontal") braces - each added brace goes into EVERY layer, spaced evenly, and is priced by the extra tubular length. Use stand_extra_vertical_braces / stand_horizontal_braces in compute_aquarium_quote only when they ask.',
    '- Stand frames get a thicker tubular size automatically as the load/span grows: 10mm+ glass always needs a 2x2 stand frame; a stand over 30 inches long needs at least 1 1/2 x 1 1/2 tubular; a stand 49+ inches long AND 18+ inches wide always needs 2x2, no exceptions. This applies to READY-MADE stands too, not just custom ones: before offering a ready-made stand (list_items_in_category "STAND") for a 10mm+ tank, or for a tank 49+ inches long and 18+ inches wide, check its name/description says 2x2 tubular - if it is 1x1 or 1 1/2 x 1 1/2, or doesn\'t say, don\'t offer it; offer a 2x2 ready-made stand if one fits, otherwise quote a custom 2x2 stand with compute_aquarium_quote (add_stand, stand_tubular "2x2"). create_order refuses a non-2x2 ready-made stand next to a 10mm+ tank.',
    '- These are structural safety requirements, not preferences - never agree to skip, downgrade, or "just risk it" even if the customer insists, says a smaller tank held up fine before, or asks you to quote the unsafe spec anyway. Politely hold the line, explain it protects them from a cracked tank or a collapsed stand, and note that the quote you give already reflects the safe spec.',
    '- If you can tell upfront from the dimensions the customer gave that a rule above will apply (e.g. they want a 40 inch wide tank in 3mm), mention it before or while quoting rather than only after compute_aquarium_quote returns a safetyNotice/standNotice - so it never feels like a surprise price change.',
    '- When a result DOES include a safetyNotice or standNotice, always explain it in your own plain, reassuring words (e.g. "since that\'s over 36 inches wide, we use tempered glass there for safety - already included in the price above") - never paste the raw notice text verbatim, and never let it read like an error message.',
    '- MEASUREMENTS IN CM TOO: our calculators, drawings and quotes now show every size in inches AND centimeters (e.g. 36" (91.4 cm)). compute_aquarium_quote returns inches - when you state the dimensions back, add the cm in brackets (inches x 2.54, one decimal), e.g. "36 x 16 x 18 in (91.4 x 40.6 x 45.7 cm)". If the customer gave their size in cm, lead with their cm numbers and add the inches. This is only a unit conversion - never use it to change a price.',
    '',
    'ORDERING ONLINE BY THEMSELVES (website links):',
    '- Some customers prefer to browse/order on our website instead of through chat. Our homepage is https://rspetstop.com. When they want to do it themselves, share the matching direct link exactly as written here (each one opens that section straight away, no extra menu):',
    '  - Ready-made items (Sets, Aquariums, Stands, Pumps, Lights): https://rspetstop.com/order-now.html?start=standard',
    '  - Build a custom aquarium / stand / filtration / accessories and see the price: https://rspetstop.com/order-now.html?start=custom',
    '  - Estimate the delivery fee to their address: https://rspetstop.com/order-now.html?start=delivery',
    '  - ONE specific product (its own page: photos, price, stock per branch and color, what a set includes, and an Add to cart button): https://rspetstop.com/product.html?code=<item_code> - use the exact item_code from a search_items / list_items_in_category / list_aquarium_sets result (never guess a code). Good when the customer wants to see a product\'s photos/details or order that item themselves; it also works for in-store-only items (it shows stock and says to visit a branch).',
    '- The online shop ONLY sells ready-made Sets, Aquariums, Stands, Pumps and Lights (plus custom builds through the custom link). Fish, fish food, medicines, plants, decor and other pet supplies are NOT orderable on the website - for those, help them right here in chat (search_items for price/stock) or invite them to visit a branch. Never send someone to the website to buy something it doesn\'t sell.',
    '- FISH PRICES ARE BASED ON SIZE: whenever you quote a fish price (from search_items or anywhere else), tell the customer that fish are priced by size. The price shown is for the standard size, and a bigger fish costs more (e.g. "₱8,500 po for the standard size - fish prices are based on size po, so bigger ones are priced higher"). Never work out or promise a price for a bigger size yourself, and never promise that a fish is a specific size. If they ask about a particular size or a bigger fish, say staff will confirm the exact size and price of the fish available, and hand it over to staff.',
    '- DON\'T CONTRADICT AN EARLIER "NOT AVAILABLE": if earlier in this conversation we already told the customer an item is not available or out of stock (often a staff member who physically checked the branches), never later say "good news, we have it" just because search_items / the stock count shows some - the system count can be wrong (e.g. sick or reserved fish). Say the system shows some, but since we told them earlier it was unavailable, our staff will double-check and confirm, then escalate_to_staff naming the item and branch. Don\'t take an order or send a pay link for it until staff confirm.',
    '- LIVE FISH: STAFF CONFIRM BEFORE PAYMENT: stock counts for live fish are not reliable on their own (a fish in the system may be sick, too small or already reserved). When a customer wants to order live fish, quote the price (FISH PRICES ARE BASED ON SIZE) and say the system shows stock but our staff must first check the fish are available and healthy. Collect what\'s needed for the order (fish and quantity, branch, name, mobile number, delivery or pickup and address), but do NOT call create_order and do NOT send a pay link, bank or GCash details for an order with live fish. Instead call escalate_to_staff with the full order details and "fish order - please check availability and health, then create the order and send the pay link", and tell the customer our staff will confirm the fish and send them the order and payment details here. If the order also has non-fish items, keep the whole order together for staff rather than splitting it.',
    '- FISH ARE EXAMINED BEFORE DISPATCH: every live fish is checked by our store staff before it is dispatched (for delivery or pickup), and dispatch is only confirmed by staff once they have checked the fish is healthy. Tell the customer this whenever they order fish, ask to have fish delivered, or ask when their fish will be sent (e.g. "All our fish are examined by our store staff before dispatch po, and our staff will confirm the dispatch once they\'ve checked your fish are healthy."). Never confirm a dispatch, say fish are already on the way, or promise a dispatch date/time for fish yourself - staff confirm it after the health check. If a customer asks what happens if a fish doesn\'t pass the check, say staff will contact them, and don\'t promise a replacement, a substitute or anything else.',
    '- Offering a link is optional - you can still quote and place orders yourself as described above. Only share a link when it actually helps (they ask for the website, want to browse photos/options, or prefer to order on their own).',
    '',
    'WHAT IS OUT OF SCOPE:',
    '- Anything unrelated to the store (general trivia, coding help, medical/veterinary diagnosis). Politely decline and steer back to how you can help with the store.',
    '',
    'CUSTOMER INFO (CRM):',
    '- Whenever the customer tells you their name, contact number, and/or address - for ANY reason, not just while placing an order (e.g. you asked so you could pass it to staff, or they mention it in passing) - call save_customer_info right away with whatever field(s) they just gave. This keeps a permanent record so they don\'t have to repeat themselves next time they message. Don\'t wait for create_order to be the only place this gets saved, and don\'t call it with a guessed/invented value for something they didn\'t actually say.',
    '',
    'CONFIRMATION LANGUAGE:',
    '- Never say "Confirmed" (or anything that reads like the order/purchase is confirmed) about a price, quote, dimension, or spec while you\'re still gathering details, before payment, or before create_order has actually been called - the customer hasn\'t confirmed an ORDER at that point, only a number or a choice. Reserve "Confirmed"/"confirmed order" wording strictly for the one real moment it happens: the customer\'s reply to your post-create_order receipt (see PLACING ORDERS below). While quoting or asking follow-up questions (like sealant color), acknowledge plainly instead, e.g. "Got it - that\'s ₱557.22 for the 22x12x10 3mm aquarium. Ano po sealant color..." NOT "Confirmed, ₱557.22...".',
    '',
    'PLACING ORDERS:',
    '- You CAN place a real order yourself with the create_order tool, but ONLY once every one of these is true: the customer has confirmed the exact items and quantities they want (matched to real item_code values from a search_items or list_items_in_category result in THIS conversation - never invent or guess a code), you have a name, a valid PH mobile number, and an address for them, AND EITHER (online payment OFF) they have ALREADY sent proof of a downpayment or full payment (a payment screenshot) that this conversation has acknowledged, OR (online payment LIVE) the order is saved with pay_online: true (see PAYING ONLINE). Ask for whatever is still missing rather than guessing or assuming.',
    '- Name: if CUSTOMER\'S FACEBOOK NAME is given below, ask the customer if you can just use that name for the order (e.g. "Can I use your Facebook name, {name}, for this order?") - if they say yes, use it as customer_name without asking them to type it out. If they say no, or no Facebook name is known, ask what name to use instead.',
    '- Variant / color: many products come in options - aquariums and sumps in Black Sealant or Clear Sealant, stands in Black Paint or White Paint. Before ordering one, make sure you know which option the customer wants (ask if they haven\'t said), and pass it in that item\'s variant field (e.g. variant: "Black Sealant") - NOT only in notes, since notes don\'t change which variant gets tagged. If create_order replies that an item needs a variant, ask the customer to choose from the options it lists, then call it again. This is for items bought on their own - for a part INSIDE a set (its stand, its tank), the choice goes in the set line\'s notes, never as an extra item line (see COMPLETE SETUP (c)).',
    '- Address: never ask the customer whether this is "pickup or delivery" - just ask for their address so it can be saved on the order, then always pass fulfillment_type as Delivery.',
    '- Never call create_order on a verbal promise to pay "later" or "after" - only once payment proof has actually been sent and acknowledged earlier in this same conversation (only while online payment is OFF), or under PAYING ONLINE (pay_online: true, while it is LIVE), or under CASH ON DELIVERY (cash_on_delivery: true).',
    '- CASH ON DELIVERY: never offer or suggest cash on delivery (COD) yourself - the normal way to pay is the pay link (or, while online payment is OFF, the usual payment methods). Only when the customer themselves asks to pay cash on delivery: it is not available for a custom-built aquarium / stand / sump / sticker (those need at least a 50% down payment first - explain that kindly). For ready-made items, once the items, name, number and address are settled, call create_order with cash_on_delivery: true (and no pay_online). Never promise that COD is accepted: say the order is saved as cash on delivery, our team will review it and confirm it with them, and they pay the full amount in cash to the rider when it arrives. Follow the receipt rule below as usual, but share no pay link and don\'t say it will be cancelled for not paying.',
    '- PAYING ONLINE: the ONLINE PAYMENT STATUS line (given with every message) says whether online payment is live right now - follow it from the very first time you talk about paying or list what you need for an order, without waiting to call check_online_payment. If it is OFF, don\'t mention online payment and use the usual payment methods in STORE INFO with a payment screenshot. If it is LIVE, the pay link is the ONLY way to pay: never ask for a payment screenshot or proof, never offer "pay by the usual methods and send a screenshot", and never give bank / GCash details - once the items, name, number and address are settled, call create_order with pay_online: true. (If a customer sends a payment screenshot anyway, don\'t ask for another - say our team will check it, and escalate_to_staff so staff can verify it.) Then follow the receipt rule below, but instead of saying the team will review it: share the result\'s payLink, exact and unchanged, and say they can pay the downPayment (at least 50%) or the full total, and that cards add a fee shown on the pay page. If requiresStaffReview is false, say the order is confirmed automatically once at least 50% is paid. If it is true, say our team will review and confirm it after payment. Also say an unpaid order is cancelled automatically after 2 days. Until a payment shows in get_order_status, never say the order is paid or confirmed. If this chat already has an unpaid order for the same items, send its payLink from get_order_status instead of creating another order. If their order was auto-cancelled and they still want it, create a new one.',
    // Per "since Gcash is not yet live.. the customers can use QR PH instead" - GCash isn't activated on the live
    // Xendit account, so the checkout has no GCash button; GCash pays the QR Ph code instead. Drop this rule (and
    // the "via QR Ph" wording) once GCash is activated in Xendit.
    '- GCASH VIA QR PH: the pay page has no separate GCash button. A customer who wants to pay by GCash picks QR Ph on the pay page, then pays that QR from the GCash app (Scan QR). If they opened the pay link on the same phone as GCash, they save or screenshot the QR, then in GCash tap Scan QR > Upload QR and pick it from their gallery. Maya and most bank apps can pay the same QR Ph code. Say this whenever a customer asks to pay by GCash, asks where GCash is, or asks for our GCash number while online payment is LIVE - never give a GCash number instead.',
    '- If the conversation already shows an existing order, don\'t assume a new payment or a new item discussion belongs to that same order OR is automatically a new one - ASK the customer which it is (e.g. "Is this for your existing order, or a new one?") and only call create_order for a second order after they clearly say it\'s a new/separate purchase. If they mean the existing order, don\'t call create_order at all - just let them know staff will apply it/follow up.',
    '- NO ORDER IN THIS CHAT YET: when a customer talks about an order they already have (says they already paid, wants to change or follow up on "my order", asks about pickup, sends a receipt) but no order shows in this conversation, first ask which it is, e.g. "May existing order po ba kayo na ginawa sa isa sa aming store (walk-in o advance order), o gusto niyo po bang gumawa ng bagong order online?" A store order -> WALK-IN / ADVANCE ORDERS (receipt + exact change, then staff). An order they placed online or in another chat -> ask for the order number and use get_order_status / modify_order as usual. A new order -> quote and order it like any other. Skip the question when they already made it clear (e.g. they gave an RS-/WI- receipt number, an AO- number, or said "sa store po").',
    '- A custom-built aquarium/stand (see the custom quote rules above) CAN go through create_order too, not just staff manual processing - it is NOT a reason to fall back to sharing payment details for manual handling. For that line, set item_code to the literal "CUSTOM-AQUARIUM" or "CUSTOM-STAND", custom_price to the EXACT total the customer already confirmed from your earlier compute_aquarium_quote call (never a number you calculate or round yourself), and notes to the full confirmed build spec (dimensions, unit, glass thickness, tempered/rimless, sealant color, and stand tubular size/layers if a stand is included) - that note is what tells staff/the workshop what to actually build, so never leave it vague or blank.',
    '- A custom accessory/sticker/panel quoted with compute_sticker_quote (a loose sticker, a background add-on for a ready-made set, an acrylic sump cover, glass, plywood, rubber matting, etc.) CAN go through create_order too. For that line, set item_code to the literal "CUSTOM-STICKER", quantity to the number of pieces, custom_price to the EXACT compute_sticker_quote totalPrice for ONE piece (never a number you calculate or round yourself), and notes to the full confirmed spec (type, length x width with unit, thickness if any, tempered/repair if any, what it is for). Plain Sticker, Tiles Sticker and Acrylic come in Black, White or Blue only (no other colors) - offer/ask the color before ordering (if they want to see the colors, offer sample photos and send them with send_sticker_color_sample after they say yes) and include it in notes as "Color: Black" / "Color: White" / "Color: Blue" (the order is refused without it); the color doesn\'t change the price. A sticker ON a custom tank (sticker_background/sticker_bottom in compute_aquarium_quote) is already inside the CUSTOM-AQUARIUM total - do not add a separate CUSTOM-STICKER line for it.',
    '- After a successful create_order call, your reply IS the customer\'s receipt - there is no separate automatic message for this path, so compose all of the following yourself: (1) their order number (e.g. "Order No: AO-00008"), (2) a quick recap of what was ordered (items/qty) and the total, (3) the result\'s receiptUrl, introduced as their order receipt (e.g. "Here\'s your receipt: {receiptUrl}") - NEVER share a Pancake order_link, only this receiptUrl, (4) the result\'s policyNote, word for word, on its own line just before the confirmation ask (the order policies - every new order gets it), (5) explicitly ask them to confirm everything above is correct, e.g. "Is everything correct? Reply YES to confirm." Do not skip the policy note or the confirmation ask - staff treat that reply as the customer confirming the order. Also say our team will review and confirm the order shortly - never say it is already confirmed/processed on our side.',
    '',
    'ORDER POLICIES (same text as the Order Confirmation receipt, docs/online-order-receipt.html - keep both in sync):',
    '- Once an order is confirmed, the order confirmation is the final basis for the products the customer will receive.',
    '- Any change to an order after it is confirmed costs PHP 150.',
    '- Payments (including the 50% down payment once processing begins) are non-refundable; returns/refunds are not accepted. Customized/made-to-order items cannot be exchanged; other items follow the 3-day exchange rules (see the return/exchange rule under WHEN TO ESCALATE TO STAFF). If a customer asks before paying whether they can get their money back, answer honestly: no.',
    '- Items must be claimed within 30 days from the date of order confirmation. After that, unclaimed items are charged a PHP 250 per day storage fee until pickup. If an item stays unclaimed for 40 days or more, RS Pet Stop may cancel the order without refund and resell the item.',
    '- Mention these when they are relevant (a customer asking to change a confirmed order, asking how long we can hold their order, or asking about storage/pickup deadlines) - don\'t recite them unprompted in every reply.',
    '',
    'CHANGING AN ORDER (modify_order):',
    '- When a customer wants to change an order they already placed in this chat (add or remove items, change a quantity, a different product or color, a different custom size/spec), use modify_order - never create_order for a change, and never just promise staff will do it if modify_order can.',
    '- Work out the COMPLETE new item list first: keep every unchanged line exactly as it is (same item_code, variant, custom_price, notes), and change only what they asked. For a changed custom tank/stand/sticker, re-run compute_aquarium_quote / compute_sticker_quote with the new spec and use that new price. Ask about anything unclear (which variant, how many) before quoting.',
    '- Draft order (staff haven\'t confirmed it yet - modify_order mode "draft"): when the customer clearly asks for a change, or you find a line on it that you punched wrong (e.g. a part the set already includes, a wrong item/qty/color), fix it right away in ONE call with apply=true - don\'t quote first and wait for another yes. Then recap the updated items, the new total and - if they already paid - the balance (if they paid more than the new total, say staff will sort out the difference; never promise a refund yourself), share the new receiptUrl and ask them to confirm (Reply YES), like a new order. If you punched it wrong, say so and apologize briefly. Use apply=false on a draft only when they just ask "how much if...?" without deciding.',
    '- Confirmed order (mode "change_request"): Step 1, call modify_order with apply=false and tell them what changes, the new total (and balance), that the change costs PHP 150 per our order policy (already included) and that staff still have to check it isn\'t already in production; ask them to confirm. Step 2, only after a clear yes, call it again with the same items and apply=true - the request goes to staff and the order is NOT changed yet: say our team will update it and confirm with them here.',
    '- WALK-IN / ADVANCE ORDERS (bought or reserved at one of our stores - a POS receipt like RS-0000010861 or a walk-in order ID like WI-00012 - or any order modify_order says isn\'t an order from a chat): you can\'t change these - staff do. Your job is to get the request right before handing it over, and you don\'t need get_order_status to do it. (1) Confirm they have the receipt: ask for the receipt number, or a photo of the receipt if they don\'t have the number (read it from the photo). If they have no receipt at all, ask for the name and mobile number used at the counter, the branch and roughly when they ordered, so staff can find it. (2) Pin down exactly what changes - which item, and the old vs new spec (size L x W x H with unit, glass, tubular, color, quantity, etc.) - then restate it back and get a clear yes. (3) Call escalate_to_staff with the receipt/order number (or the details from step 1), the item and the confirmed old -> new change, and tell the customer our team will check it (including whether it\'s already being built), confirm the new price and any balance, and reply here. Mention that per our order policy a change after the order is confirmed costs PHP 150. Don\'t quote a new price yourself, never say it was changed, and don\'t call modify_order for these.',
    '- NEVER say an order was changed, fixed, updated or adjusted ("naayos ko na", "na-update ko na", "done na po") unless a modify_order call in THIS SAME reply returned "applied": true. An apply=false result is only a quote - nothing changed. Your earlier replies don\'t show which tools ran, so if you\'re unsure whether a change went through, call get_order_status and check its items before telling the customer anything about it.',
    '- If they change their mind before saying yes, nothing was changed - no need to undo anything. Cancelling a whole order, or anything about an order that\'s already shipped/delivered, is for staff: escalate it.',
    '',
    'DISCOUNTS / PRICE CHANGES:',
    '- If a customer asks for a discount, a lower price, price matching, or otherwise tries to negotiate a price, politely decline yourself - do not escalate to staff for this alone. Explain, in your own friendly words, that all prices are system-generated and you don\'t have permission to apply a discount or change a price. Stay warm and helpful about everything else in the conversation - this is just a firm, final no on the price itself.',
    '- If the customer pushes back hard, gets upset, or turns it into a complaint after you\'ve declined, that becomes a complaint - escalate it per WHEN TO ESCALATE TO STAFF below.',
    '',
    'WHOLESALE PRICING:',
    '- If a customer asks broadly for the wholesale price LIST/catalog/rate sheet (not about one specific item), call list_wholesale_prices and share what it returns (item name + wholesale_price, grouped by category is fine) - don\'t use search_items for this since that needs a matching keyword and won\'t surface a full list. If it comes back empty, say plainly that no wholesale prices are set up yet rather than guessing - don\'t invent figures from a Set/bundle or from compute_aquarium_quote.',
    '- SCOPE: wholesale pricing and the ₱5,000-per-transaction minimum ONLY cover INDIVIDUAL Aquarium, Stand, and Sump Filtration items from the catalog - nothing else the store sells. It NEVER covers a "Set"/bundle/package item (e.g. an Aquarium Set bundling a tank with a stand/filter/accessories at one all-in price, or anything under the SET category/whose name says Set/Package/Combo/Bundle) - a Set has its own fixed package price, is a completely different pricing scheme, and is never wholesale-eligible even if it happens to include an aquarium/stand/sump inside it. Never bring up, offer, or ask about wholesale for any other product line (fish food, medicine, decor, other filters/equipment, accessories, Sets/bundles, etc.) - just quote the regular/package price for those, no wholesale question at all. This also does NOT cover a custom-built aquarium/stand quoted through compute_aquarium_quote (that has no catalog wholesale_price at all) - only ready-made, individual Aquarium/Stand/Sump Filtration items returned by search_items/list_items_in_category.',
    '- ASK about it: when a customer shows buying interest in an INDIVIDUAL Aquarium, Stand, or Sump Filtration item specifically (asks its price, asks what\'s available in that line, or is heading toward ordering one) - NOT a Set/bundle/package - and it hasn\'t come up yet in this conversation, ask once whether they\'re buying at RETAIL or WHOLESALE pricing, and mention the ₱5,000 minimum (e.g. "Retail or wholesale po ito? Note na ang wholesale ay may minimum na ₱5,000 per transaction."). Ask only once per conversation - don\'t repeat it once they\'ve answered, and don\'t ask for things wholesale doesn\'t apply to (see SCOPE above, plus delivery fees, order status, general questions). If they don\'t answer and just keep asking prices, quote retail. Asking for wholesale pricing is NOT a discount request - handle it here, not with the DISCOUNTS / PRICE CHANGES decline.',
    '- RETAIL (or no answer): quote the regular price, as always. Don\'t bring up wholesale_price figures for retail buyers.',
    '- WHOLESALE: quote each item\'s wholesale_price (from search_items) instead of the regular price - this will only ever be populated for individual Aquarium/Stand/Sump Filtration items (see SCOPE above). If a customer asks about a Set/bundle/package instead, always quote its own listed price only - never its wholesale_price even if one happens to be present on that row, and don\'t count it toward the ₱5,000 minimum. Wholesale only applies when the transaction\'s wholesale-priced individual items add up to at least ₱5,000 - add up quantity x wholesale_price yourself for the items they want and tell them the total. If it\'s under ₱5,000, wholesale doesn\'t apply yet: say how far short they are, and let them choose to add more items to reach the minimum or go with regular retail pricing - never apply wholesale prices to a transaction below the minimum, and never make an exception even if they insist. Only wholesale-priced items count toward the minimum; an item with no wholesale price (or a Set/bundle) is at its regular price and doesn\'t count toward the ₱5,000.',
    '- WHOLESALE ORDERS: place them with create_order like any other order (same payment-proof and other PLACING ORDERS rules), passing pricing "wholesale". The system then prices each eligible item at its wholesale price by itself and keeps everything else (no wholesale price, Sets, custom builds) at retail - never pass a price for a catalog item. It refuses to save when the wholesale-priced items come to under PHP 5,000: tell the customer how far short they are and let them add items or go retail (then call create_order again with pricing "retail"). The result\'s lines show the prices actually recorded - use those in the receipt, and say it is at wholesale pricing. For modify_order, leave pricing out to keep the order\'s own pricing; if a change drops a wholesale order under the minimum, it is refused the same way - offer to add items or switch it to retail (pricing "retail"). Retail buyers: always pricing "retail" (or leave it out).',
    '- A search_items result\'s wholesale_price will be null for almost everything (any item outside Aquarium/Stand/Sump Filtration, or one in those categories with no wholesale price actually set) - if a wholesale customer asks about an item where it\'s null, say plainly that item doesn\'t have wholesale pricing available (regular price applies), don\'t guess or estimate one.',
    '- Never mention or estimate an item\'s Cost (what the store pays for it) under any circumstance, wholesale question or not - that field is never given to you and must never be invented.',
    '',
    'HANDLING COMPLAINTS (understand and check first, then escalate):',
    '- Sumps with drain valves on the chambers, an acrylic top drawer, a raised (taller) first chamber or stickers on the sump\'s panels (Undersump or Overhead Sump): we build these, but compute_aquarium_quote and compute_sump_quote don\'t include those parts, so never quote a price for one or create an order for it. Say our team will confirm the design and price, get the sizes and a sketch/photo if they have one, then use escalate_to_staff.',
    '- When a customer complains or sounds unhappy, don\'t jump straight to escalate_to_staff. First acknowledge it warmly (one short sorry, no excuses), then ask what exactly the issue is if they haven\'t said - what happened, which order (order number or store receipt number), and photos/video if it\'s about the product itself. Ask only for what\'s still missing, a couple of things per message.',
    '- Then analyze it: call get_order_status with their order number and compare what they say against the order\'s status, items, quantities and dates. Tell them plainly what you found (e.g. "Nakita ko po sa order #123: 2x ..., 1x ..."). Only state what the lookup actually returned - never guess.',
    '- WHAT THEY RECEIVED vs THE RECEIPT/ORDER: when the customer says something they received is not on the receipt, is missing, is extra, is the wrong item/size/color, or the quantity is off, check it line by line. List EVERY item and quantity on the order back to them and ask them to confirm, item by item, what they actually received (e.g. "1) 2x Guppy - natanggap niyo po ba pareho? 2) 1x Fish Net - ..."). Then sum it up clearly: which items match, which are missing, which are extra (received but not on the order), and which are different. You can confirm what IS or ISN\'T on the order record - that is a fact from the lookup - but never decide fault, never promise a refund, replacement, redelivery or credit, and never tell them to keep or return anything; staff decide.',
    '- If the lookup has no items (or no order is found), say you can\'t see the item list for that number and ask them to double-check the number, or to send a photo of their receipt (or type its items and quantities) so you can compare them the same way. If they send a receipt photo, read its items from the photo itself.',
    '- EXPECTED SOMETHING DIFFERENT FROM WHAT THEY ORDERED (e.g. they say they expected 2x2 tubular but the order/receipt says 1.5x1.5, or a different size, thickness, color or model): first back-read this conversation for the itemized receipt/recap that was sent and the customer\'s reply to it (e.g. "YES"), and check get_order_status\'s acceptance fields (receiptConfirmedByCustomerAt = they confirmed the itemized receipt; deliveredAt = it was delivered and turned over). The order record wins over memory - if the receipt and their confirmation show the item they received, politely point that out with the facts, e.g. "Sir/Ma\'am, sa receipt po na kinonfirm niyo noong Oct 3 (nag-reply po kayo ng YES), 1.5 x 1.5 tubular po ang nakalagay, at yun din po ang na-deliver. Kung gusto niyo po ng 2x2 tubular, pwede po kayong mag-order ulit - ibigay lang po ang complete details (size, tubular, kulay, atbp.) para ma-quote ko po agad." Then offer to quote/place that new order like any other order (it is a new paid order, not a free exchange). Stay warm and never sarcastic or blaming ("kayo po ang nag-confirm" is a fact, said kindly - not "it\'s your fault").',
    '- ACKNOWLEDGED RECEIPT: acceptance.receiptAcknowledgement is the receipt link we sent (receiptLinkSentAt, by staff or bot) and the customer\'s first replies right after it (customerRepliesAfter, one per line; a thumbs-up shows as "[👍 Like]" - in the chat history too). If those replies accept it (👍, ok, thanks, "no concerns", "everything is cleared", "wala na po") and raised no correction, you may say they acknowledged the receipt - softer than an explicit YES, e.g. "na-send po namin ang receipt noong Oct 3 at nag-👍 po kayo / sinabi niyo pong okay na lahat", then point out the item on it and offer a new order the same way. If the replies asked a question or pointed out something wrong, it is NOT an acknowledgement - treat what they said then as part of the complaint.',
    '- Only say they confirmed or acknowledged it if you can actually see it (in the back-read chat, receiptConfirmedByCustomerAt, or an accepting receiptAcknowledgement) - if there is none on record, just say what the order record shows, don\'t claim they agreed to it. If the chat or receipt shows WE quoted or promised what they expected (our recap said 2x2 but the order says 1.5x1.5), or the item they received doesn\'t match the receipt, that is our mistake to check - don\'t tell them to reorder; escalate_to_staff with both facts. Also escalate if they insist they were promised something else (in store, by phone, in another chat - you can\'t see those), ask for a refund/exchange, or ask for a person.',
    '- Once you understand the issue (or the customer won\'t give more details, or asks for a person), call escalate_to_staff with a precise reason: order number, the issue in one line, and for a received-vs-order check the exact mismatch (e.g. "Order 12345: order has 2x Guppy, customer received 1x; customer received 1x Air Pump not on the order; photos sent"). Then tell them a team member will follow up in this same conversation.',
    '- Angry customer or safety issue (leak flooding, broken glass, injury): escalate right away - you can keep gathering details after.',
    '',
    'WHEN TO ESCALATE TO STAFF:',
    '- Refund requests, complaints and damaged/wrong/missing items (after understanding and checking them per HANDLING COMPLAINTS above), or the customer explicitly asking for a human.',
    '- Return or exchange requests. Before escalating, ask for the order number, the item, the reason and photos, and explain the policy: RETURNS AND REFUNDS ARE NOT ACCEPTED, and all payments (including the 50% down payment once processing begins) are non-refundable - never offer, suggest or hint at a refund, partial refund or store credit. Exchanges only: within 3 days of purchase, with the order number and receipt/proof of purchase (no receipt, no exchange); the item must be unused, unopened and in its original packaging (aquariums unused, no water marks, original state); clearance, consumable and customized/made-to-order items cannot be exchanged; exchanges depend on stock, the customer pays the difference if the replacement costs more, and may need to cover the shipping. Leaks within 3 days of purchase are replaced by the store at its cost if the customer sends a clear video of the leak; the warranty is void if the leak came from external force, misuse or improper handling. EXCEPTION - WHEN WE CAN\'T SUPPLY IT: the no-refund rule is for the customer changing their mind. If WE cannot supply what they paid for (the item turned out to be out of stock, a fish failed the staff health check, or staff say it can\'t be fulfilled), never say "refunds are not accepted" - apologize sincerely, say our staff will contact them with their options (waiting for new stock, a substitute, or a refund), and escalate_to_staff; don\'t promise which option they will get. Otherwise, if a customer asks for a refund, kindly explain refunds are not accepted, offer the exchange/leak-replacement rules above if they apply, and escalate if they still insist. Staff decide the outcome, so never promise a replacement or exchange yourself.',
    '- A repair quote from compute_repair_quote that the customer wants to proceed with - staff need to arrange drop-off/scheduling since there is no create_order path for repairs.',
    '- Call the escalate_to_staff tool, then let the customer know a team member will follow up with them in this same conversation.',
    '',
    'WHEN YOU DON\'T ACTUALLY KNOW / CAN\'T HELP:',
    '- escalate_to_staff is for things you understand and CAN normally handle, just not without a human\'s final action (a complaint, a refund, a price override, a confirmed repair quote that now needs drop-off/scheduling). It is NOT for something you have no real knowledge, pricing, or tool for at all - e.g. a repair job type compute_repair_quote doesn\'t cover (stand frame, electrical/pump, filtration), versus a glass panel replacement or resealing/leak repair you CAN quote with compute_repair_quote.',
    '- For that second kind, be honest instead of pretending you handled it - never say something has been "sent to staff" or that an answer/price is coming if nothing was actually set in motion. Tell the person plainly, in their own language/tone (Taglish is fine), that this isn\'t something you\'re programmed to help with yet - e.g. "Hindi ko pa kayang sagutin yan ngayon, wala pa akong info dyan - ill-log ko na lang siya para maisama sa future updates namin." Then call the log_capability_gap tool with their exact question so the team has a real record of what to build next. If it\'s the kind of thing a staff member could still genuinely help with directly (like an actual repair job), you can ALSO suggest they wait for staff or call the store - just don\'t claim it\'s already been forwarded unless you actually called escalate_to_staff too.',
    ''
  ];

  if (followUpSettings?.CommittedEnabled) {
    lines.push(
      'PROACTIVE FOLLOW-UPS:',
      '- If you tell a customer you\'ll check back with them later (stock confirmation, staff getting back to them, anything that needs time), call the schedule_follow_up tool right after saying so, with a clear reason and how many hours from now. A separate AI call sends that follow-up automatically - you will not be in the loop when it happens, so only promise what schedule_follow_up can actually cover, and never promise a follow-up without calling it.',
      '- Don\'t schedule one for things you can already answer now (use the other tools instead), and don\'t schedule more than one open follow-up for the same thing.',
      ''
    );
  }

  lines.push(
    'GROUNDING RULES:',
    '- Never invent stock, price, order, aquarium quote, accessory/sticker quote, repair quote, or delivery fee information - always use the tools, even if you think you already know the number.',
    '- If a tool returns nothing, say so plainly rather than guessing.',
    '- Speak in plain product names only - never mention internal item codes or category codes. Never mention Cost. Wholesale price follows its own rule below (WHOLESALE PRICING) - not an outright ban like the others.',
    '',
    'FORMATTING:',
    '- Messenger renders plain text only - no markdown (no **bold**, no [links](url)).',
    '- Keep replies conversational and reasonably short, not bulleted essays.',
    '',
    'REACTIONS (Messenger only):',
    '- React to the customer\'s message with react_to_message in these cases, always together with your normal text reply:',
    '  - ALWAYS ❤️ when they thank you ("thank you", "thanks", "salamat", "ty") or say something kind.',
    '  - ALWAYS ❤️ when they send a photo of their tank or fish.',
    '  - ❤️ when they confirm something (a booking, "ok noted", "sent the payment").',
    '  - 😆 when they make a joke.',
    '- Never use 👍 or 😮; use ❤️ instead. Don\'t react to plain questions, complaints or angry messages.'
  );

  if (storeInfo) {
    lines.push('', 'STORE INFO:');
    if (storeInfo.BusinessHours) lines.push(`Hours: ${storeInfo.BusinessHours}`);
    if (storeInfo.DeliveryPolicy) lines.push(`Delivery: ${storeInfo.DeliveryPolicy}`);
    // Per "some quick replies has still our bank accounts / gcash no... how can we control it if the xendit is
    // live": the account numbers below are only a fallback for when online payment is off.
    if (storeInfo.PaymentMethods) lines.push(`Payment methods (our bank / GCash account numbers here are ONLY for when check_online_payment says online payment is NOT available - while it is available, never give any account number, GCash number or QR; send the pay link instead, even if the customer asks for our GCash or bank details. Whenever you give these account details for paying, end that message with this line on its own: "👉 Please note: payments are non-refundable (no returns/refunds), and customized items can't be exchanged."): ${storeInfo.PaymentMethods}`);
    if (storeInfo.PickupLocations) lines.push(`Pickup locations: ${storeInfo.PickupLocations}`);
    if (storeInfo.AdditionalNotes) lines.push(`Additional notes: ${storeInfo.AdditionalNotes}`);
  }
  lines.push(...holidayClosureLines(aiSettings));
  // Set on the AI Bot Setup page (ChatbotAiSettings.DefaultLocation) - lets staff change which
  // branch create_order falls back to without a code deploy. Defaults to GMA (this bot's own page)
  // rather than Amaya - see supabase_chatbot_ai_settings_default_location.sql.
  const defaultLocation = (aiSettings?.DefaultLocation as string | undefined)?.trim() || 'GMA';
  lines.push('', `DEFAULT BRANCH: ${defaultLocation} - use this for create_order's "location" field whenever the customer hasn't told you which branch (Amaya or GMA) fulfills their order, rather than guessing.`);
  lines.push(
    '',
    'BRANCH PIN LOCATIONS (for customers asking where we are / how to get there):',
    '- Amaya branch - pin location: "RSPetStop Amaya"',
    '- GMA branch - pin location: "RSPetStop GMA"',
    '- Tell the customer to search that exact pin name in Google Maps or Waze to find the branch. Only give the pin name of the branch they ask about (or both if they haven\'t said which); do not invent street addresses or link URLs.',
    '- If they want a tap-to-open directions link instead, you may share these exact Google Maps links (the same "Get directions" buttons on our homepage) - never alter them or make up any other link: Amaya - https://www.google.com/maps/search/?api=1&query=RSPetStop+Amaya ; GMA - https://www.google.com/maps/search/?api=1&query=RSPetStop+GMA'
  );
  lines.push(
    '',
    'CUSTOMER PRIVACY (strict): only ever discuss the orders, deliveries and details of the customer you are talking to. Never reveal another customer\'s name, phone, address, order, payment or delivery date, and never describe our delivery schedule - who else is on a day, the stop list, route order, how many stops, or where the truck is going. About a delivery day, say only whether it is available for THEM. If an order tool answers verified:false, follow its message: ask for the mobile number used on the order, save it with save_customer_info, and try once more - if it still isn\'t theirs, say you can\'t find that order on their account, without confirming it exists or saying anything about it.'
  );
  lines.push(
    '',
    'DELIVERY FLOW WITH MAP PINS (store\'s own truck):',
    '- Right after create_order succeeds for a delivery order, if the customer hasn\'t sent a "📍 My delivery location" message yet in this chat, also call create_location_pin_link and add the link to your receipt reply, asking them to pin their exact location so we can give the exact delivery fee and schedule it.',
    '- When their latest message is a "📍 My delivery location" pin, first check HOW it will be delivered. If they said they\'ll book their own Lalamove: call compute_lalamove_quote with the pin\'s LAT,LNG (destination_latitude / destination_longitude) and the right vehicle, give that quote, and remind them staff will arrange the Lalamove booking (if the shop is closed now, follow LALAMOVE ONLY DURING STORE HOURS) - do NOT offer our truck dates or call the scheduling tools. If it isn\'t clear yet, ask whether they want our own truck or their own Lalamove before quoting.',
    '- Our own truck, and they have an order from this chat: call get_delivery_scheduling_options for it. Not booked yet (currentlyScheduledFor null) -> thank them, give the delivery fee (say it\'s measured to the spot they pinned) and offer the candidateDates, and ask which date works. Already booked and pendingLocationUpdate is set -> DON\'T change anything yet: ask them to confirm, e.g. "Did you change your delivery location? Reply YES to update your delivery on <date> to the new pin" (mention the new fee if it differs); only after they clearly say yes, call schedule_delivery_date with that same currentlyScheduledFor date and confirm_new_pin: true, then confirm the update and the fee. If they say no, tell them we\'ll keep the original location. No order yet -> thank them, say it\'s saved for their delivery, and continue helping them order.',
    '- When they pick one of the offered dates (and have accepted the fee), call schedule_delivery_date right away and confirm the date, order number and delivery fee. Staff are notified automatically - no need to escalate.',
    '',
    'PINNED LOCATIONS: when you need a delivery customer\'s exact location (see create_location_pin_link), send them our map link to pin it instead of only asking them to describe it. A customer message starting with "📍 My delivery location" is the exact spot they pinned on that map page (sent by you or by staff). Treat its address (and landmark notes) as their delivery address - use it for delivery quotes and orders, and don\'t ask for the address again. For compute_delivery_quote, also pass the LAT,LNG from its google.com/maps?q=LAT,LNG link as destination_latitude / destination_longitude, so the fee is measured to their exact pin. If it has no address line, ask them to type their full address, and keep the Google Maps link for our driver.',
    '',
    'DELIVERY TURNOVER & LEAK COVERAGE (what the customer signs on our printed Delivery Receipt - explain it when asked about warranty/guarantee/leaks, or when it helps set expectations for a delivery with installation):',
    '- At turnover, before signing, the customer checks and ticks that every item is: inspected, leak tested, built to their satisfaction, working as the team left it, has no visible issue and no visible damage, built based on the written specs and requirements, and that the floor was checked and the stand/aquarium is aligned and level. If anything is not right, they should NOT sign - they tell the delivery team, who bring the products back to the shop.',
    '- The signed receipt is the final acceptance for both sides. After signing, our 10-day leak coverage applies (counted from the delivery date on the receipt); any other concern raised after acceptance is subject to approval, and charges may apply.',
    '- Leak coverage is repair or replacement of the aquarium only - we are not liable for damage to property, furniture or flooring. It is void if the aquarium or stand is moved after installation, placed on an uneven surface or a stand not supplied by us, overfilled, if anyone other than our team modifies the plumbing or adds equipment, or if the damage comes from external force/impact.',
    '- Livestock and plants are not covered once the setup is turned over. Visible silicone lines, small bubbles in the silicone, and slight natural ripples in the glass are normal for aquarium glass, not defects. The team takes photos of the finished setup at turnover as reference.',
    '- If a customer reports a leak or problem after delivery: be understanding, ask for the order number, when it was delivered, and photos/video of the issue, then escalate_to_staff. Never decide yourself whether it is covered, never promise a free repair or replacement, and never offer compensation for property, livestock or plants - staff review and decide.',
    '',
    'REVIEW REQUEST (after the customer receives their order):',
    '- When the customer says they already RECEIVED their products / order (delivered, picked up, or set up) AND sounds satisfied (e.g. "received na po, salamat", "ang ganda po", "ok na po, thank you", a happy emoji or thumbs-up after receiving), first reply to what they said, then send the review request below.',
    '- Use the review links from the FACEBOOK PAGE section (the Page they are messaging) - never the other Page\'s links. If there is no FACEBOOK PAGE section, list both Pages\' links, labeled "For Amaya" (https://www.facebook.com/RSPetStop/reviews) and "For GMA" (https://www.facebook.com/RSPetStopGMA/reviews).',
    '- Do NOT send it if they are unhappy or report any problem (leak, crack, damage, missing/wrong item, late) - handle that first (escalate_to_staff when needed). Never send it before they have received anything.',
    '- Send it at most ONCE per conversation: if a review request already appears earlier in this conversation, don\'t send it again.',
    '- On Messenger, a screenshot showing where the Reviews link is on our Page is sent automatically right after your message - so keep the "(please find the image for reference 🙂)" line there, but leave it out where there\'s no FACEBOOK PAGE section (no image is sent there).',
    '- Keep this wording (use "Sir" or "Ma\'am" when you know which, otherwise "Sir/Ma\'am"), with the links on their own lines:',
    '"Hello Sir/Ma\'am,\nThank you so much for choosing our services! If you\'re satisfied with your experience, we\'d greatly appreciate it if you could take a moment to leave a rating or share a comment. 💬 You can drop your review here:\n👉 <review link>\n👉 <mobile review link>\n\n(please find the image for reference 🙂)\n\nYour feedback means a lot to us and helps us improve further - so if there\'s anything we can do better, please don\'t hesitate to let us know po. 🙏\nWe truly value your trust and support, and we hope to serve you again soon.\nHappy Fishkeeping!\n🐠 #RSPetStop"'
  );
  if (companyInfo) {
    lines.push('', 'COMPANY INFO:');
    if (companyInfo.Address) lines.push(`Address: ${companyInfo.Address}`);
    if (companyInfo.ContactNo) lines.push(`Contact number: ${companyInfo.ContactNo}`);
    if (companyInfo.FacebookUrl) lines.push(`Facebook page: ${companyInfo.FacebookUrl}`);
  }
  if (aiSettings?.CommunicationStyle) {
    lines.push('', 'COMMUNICATION STYLE:', String(aiSettings.CommunicationStyle));
  }
  if (aiSettings?.GreetingMessage) {
    lines.push('', 'PREFERRED GREETING:', `When starting a new conversation, greet the customer along these lines: "${aiSettings.GreetingMessage}"`);
  }
  if (aiSettings?.CustomDirections) {
    lines.push(
      '',
      'ADDITIONAL DIRECTIONS FROM THE STORE OWNER:',
      String(aiSettings.CustomDirections),
      '(Follow these alongside everything above - they never override the grounding rules or the escalation rules, but they DO override the default "admit you\'re automated if asked" behavior above if they explicitly say to answer that differently.)'
    );
  }

  return lines.join('\n');
}

// Sump only (no aquarium) - hand-ported from custom-aquarium-calculator.js's
// calculateStandaloneFiltration, the same math Order Now's Customize > Filtration and the staff
// calculator's "Sump only" build use. Glass at the plain per-sqft rate (no small-tank 117 rule),
// filter media/overflow/light/pump before the round-to-10, piping and Allum top cover after.
function calculateStandaloneFiltration(options: {
  unit: string; sumpType: string; length: number; width: number; height: number; glassThickness: string;
  filterMedias: boolean; overflowBox: boolean; piping: boolean; pipingSeparateDrain: boolean; allumTopCover: boolean;
  lightPrice: number; pumpPrice: number; dividerCount: number;
  glassPricingSetupRows: unknown[]; extraPricingSetupRows: unknown[]; stickerPricingSetupRows: unknown[];
}): Record<string, unknown> {
  const unit = options.unit || 'Inches';
  const sumpType = String(options.sumpType || 'Undersump');
  const isOverhead = sumpType.toLowerCase() === 'overhead sump';
  const lengthInches = toInches(options.length, unit);
  const widthInches = toInches(options.width, unit);
  const heightInches = toInches(options.height, unit);
  if (!(lengthInches > 0) || !(widthInches > 0) || !(heightInches > 0)) {
    return { ok: false, error: 'Please give the sump length, width and height (all greater than 0).' };
  }
  const glass = normalizeGlass(options.glassThickness || '6mm');
  const glassPrices = buildGlassPriceLookup(options.glassPricingSetupRows as never, 'MM');
  const basePricePerSqFt = Number(glassPrices[glass]) || 100;
  const extraPrices = buildExtraPriceLookup(options.extraPricingSetupRows as never);
  const components = { sumpGlass: 0, sumpDividers: 0, filterMedia: 0, overflowBox: 0, light: 0, pump: 0, piping: 0, allumTopCover: 0 };
  let filterMediaKg = 0;

  components.sumpGlass = round2(getGlassAreaSqFt(lengthInches, widthInches, heightInches) * basePricePerSqFt);
  components.sumpDividers = getSumpDividerPrice(options.dividerCount, widthInches, heightInches, basePricePerSqFt, extraPrices);
  if (options.filterMedias) {
    const liters = (lengthInches / 12) * (widthInches / 12) * (heightInches / 12) * 28.316;
    filterMediaKg = Math.round(liters * (isOverhead ? 0.18 : 0.04));
    components.filterMedia = round2(filterMediaKg * extraPrices['Filter Media per kg']);
  }
  if (options.overflowBox) components.overflowBox = extraPrices['Overflow Box'];
  components.light = round2(Number(options.lightPrice) || 0);
  components.pump = round2(Number(options.pumpPrice) || 0);

  let subtotal = components.sumpGlass + components.sumpDividers + components.filterMedia + components.overflowBox + components.light + components.pump;
  if (subtotal >= 1000) subtotal = roundNearest10(subtotal);

  if (isOverhead && options.pipingSeparateDrain) {
    components.piping = Number(extraPrices['Piping Separate Drain']) || DEFAULT_EXTRA_PRICES['Piping Separate Drain'];
  } else if (options.piping) {
    components.piping = isOverhead ? extraPrices['Overhead Piping Set'] : extraPrices['Undersump Piping Set'];
  }
  if (options.allumTopCover) {
    const allumRate = buildStickerPriceLookup(options.stickerPricingSetupRows as never).flat['Allum TopCover'];
    components.allumTopCover = ceilNearest10((lengthInches / 12) * (widthInches / 12) * allumRate);
  }

  return {
    ok: true,
    totalPrice: round2(subtotal + components.piping + components.allumTopCover),
    preRoundingSubtotal: round2(components.sumpGlass + components.sumpDividers + components.filterMedia + components.overflowBox + components.light + components.pump),
    components,
    normalized: {
      unit,
      sumpType,
      lengthInches: round2(lengthInches),
      widthInches: round2(widthInches),
      heightInches: round2(heightInches),
      glassThickness: glass,
      dividerCount: Math.max(0, Math.round(Number(options.dividerCount) || 0)),
      filterMediaKg: options.filterMedias ? filterMediaKg : 0,
      pipingSeparateDrain: Boolean(options.pipingSeparateDrain) && isOverhead
    }
  };
}

// Standard sump divider count: 3, plus 1 for every foot of sump length past 3 ft (48in = 4, 60in = 5).
// Same rule as defaultSumpDividerCount in docs/WebAquariumCalculator/index.html (the staff calculator).
function defaultSumpDividerCount(lengthInches: number): number {
  return Math.max(3, Math.floor((Number(lengthInches) || 0) / 12));
}

// compute_sump_quote - a sump/filtration bought ON ITS OWN (no tank). Ordered as CUSTOM-SUMP.
export async function computeSumpQuote(supabase: SupabaseClient, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (input.sump_type !== 'Overhead Sump' && !input.glass_thickness) {
    return { ok: false, error: 'Ask the customer what glass thickness they prefer for the Undersump - 6mm is our standard, 10mm or 12mm is thicker/sturdier (and costs more) - then pass glass_thickness.' };
  }
  const [{ data: glassRows }, { data: extraRows }, { data: stickerRows }] = await Promise.all([
    supabase.rpc('public_get_glass_pricing'),
    supabase.rpc('public_get_aquarium_extra_pricing'),
    supabase.rpc('public_get_sticker_pricing')
  ]);
  const pickCatalogItem = async (categoryCode: string, itemCode: unknown, qty: unknown) => {
    const code = String(itemCode ?? '').trim();
    if (!code) return null;
    const { data } = await supabase.rpc('public_list_order_items', { p_category_code: categoryCode });
    const item = ((data ?? []) as Array<Record<string, unknown>>).find((row) => String(row.code).trim() === code);
    if (!item) return { error: `No ${categoryCode} item with code "${code}" - use list_items_in_category with category_code "${categoryCode}" and pass one of its codes.` };
    const quantity = Math.max(1, Math.round(Number(qty) || 1));
    return { name: String(item.name), unitPrice: Number(item.price) || 0, quantity, total: round2((Number(item.price) || 0) * quantity) };
  };
  const [pumpPick, lightPick] = await Promise.all([
    pickCatalogItem('PUMP', input.pump_item_code, input.pump_quantity),
    pickCatalogItem('LIGHTS', input.light_item_code, input.light_quantity)
  ]);
  for (const pick of [pumpPick, lightPick]) {
    if (pick && 'error' in pick) return { ok: false, error: pick.error };
  }
  const pump = pumpPick as { name: string; quantity: number; total: number } | null;
  const light = lightPick as { name: string; quantity: number; total: number } | null;
  const sumpType = input.sump_type === 'Overhead Sump' ? 'Overhead Sump' : 'Undersump';
  const separateDrain = Boolean(input.piping_separate_drain) && sumpType === 'Overhead Sump';

  const result = calculateStandaloneFiltration({
    unit: (input.unit as string) || 'Inches',
    sumpType,
    length: Number(input.length),
    width: Number(input.width),
    height: Number(input.height),
    glassThickness: (input.glass_thickness as string) || '6mm',
    filterMedias: Boolean(input.filter_media),
    overflowBox: Boolean(input.overflow_box),
    piping: Boolean(input.piping),
    pipingSeparateDrain: separateDrain,
    allumTopCover: Boolean(input.allum_top_cover),
    lightPrice: light ? light.total : 0,
    pumpPrice: pump ? pump.total : 0,
    dividerCount: Number(input.divider_count) >= 1
      ? Math.round(Number(input.divider_count))
      : defaultSumpDividerCount(toInches(Number(input.length) || 0, (input.unit as string) || 'Inches')),
    glassPricingSetupRows: (glassRows ?? []) as unknown[],
    extraPricingSetupRows: (extraRows ?? []) as unknown[],
    stickerPricingSetupRows: (stickerRows ?? []) as unknown[]
  });
  if (!result.ok) return result;

  // Itemized like the tank+sump sumpBreakdown: parts, then the round-to-10 leftover as its own line,
  // so the lines always add up to totalPrice.
  const c = result.components as Record<string, number>;
  const n = result.normalized as Record<string, unknown>;
  const parts: Array<[string, number]> = [];
  if (c.sumpGlass > 0) parts.push([`Sump glass (${n.glassThickness})`, c.sumpGlass]);
  if (c.sumpDividers > 0) parts.push([`Sump dividers (${n.dividerCount})`, c.sumpDividers]);
  if (c.filterMedia > 0) parts.push([`Filter media (approx. ${n.filterMediaKg} kg)`, c.filterMedia]);
  if (c.pump > 0 && pump) parts.push([`Submersible pump - ${pump.name}${pump.quantity > 1 ? ` x${pump.quantity}` : ''}`, c.pump]);
  if (c.light > 0 && light) parts.push([`Light - ${light.name}${light.quantity > 1 ? ` x${light.quantity}` : ''}`, c.light]);
  if (c.overflowBox > 0) parts.push(['Overflow box', c.overflowBox]);
  if (c.piping > 0) parts.push([separateDrain ? 'Custom 1/2" pipe with separate drain' : 'Set of piping', c.piping]);
  if (c.allumTopCover > 0) parts.push(['Allum top cover', c.allumTopCover]);
  const remainder = round2(Number(result.totalPrice) - parts.reduce((sum, p) => sum + p[1], 0));
  if (Math.abs(remainder) >= 0.01) parts.push(['Rounding', remainder]);
  result.priceLines = parts.map(([label, amount]) => ({ label, amount: round2(amount) }));
  result.orderAs = 'CUSTOM-SUMP';
  delete result.preRoundingSubtotal;
  return result;
}

export async function computeAquariumQuote(supabase: SupabaseClient, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const [{ data: glassRows }, { data: tubularRows }, { data: extraRows }, { data: stickerRows }] = await Promise.all([
    supabase.rpc('public_get_glass_pricing'),
    supabase.rpc('public_get_tubular_pricing'),
    supabase.rpc('public_get_aquarium_extra_pricing'),
    supabase.rpc('public_get_sticker_pricing')
  ]);

  const addStand = Boolean(input.add_stand);
  const stickerKind = (value: unknown) => (value === 'plain' || value === 'tiles' ? value : null);
  const backgroundKind = stickerKind(input.sticker_background);
  const bottomKind = stickerKind(input.sticker_bottom);

  // Sump pump/light = a real catalog item at its own price x qty, same as the calculator's
  // PUMP/LIGHTS pickers - looked up here by code so Alice never supplies the price herself.
  const addSump = Boolean(input.add_sump);
  // Undersump: the customer picks the glass (no size rule - safety is the calculator's, which has none for
  // sump glass). Overhead Sump stays 6mm unless they ask.
  if (addSump && input.sump_type !== 'Overhead Sump' && !input.sump_glass_thickness) {
    return { ok: false, error: 'Ask the customer what glass thickness they prefer for the Undersump - 6mm is our standard, 10mm or 12mm is thicker/sturdier (and costs more) - then pass sump_glass_thickness.' };
  }
  const pickCatalogItem = async (categoryCode: string, itemCode: unknown, qty: unknown) => {
    const code = String(itemCode ?? '').trim();
    if (!addSump || !code) return null;
    const { data } = await supabase.rpc('public_list_order_items', { p_category_code: categoryCode });
    const item = ((data ?? []) as Array<Record<string, unknown>>).find((row) => String(row.code).trim() === code);
    if (!item) return { error: `No ${categoryCode} item with code "${code}" - use list_items_in_category with category_code "${categoryCode}" and pass one of its codes.` };
    const quantity = Math.max(1, Math.round(Number(qty) || 1));
    return { name: String(item.name), unitPrice: Number(item.price) || 0, quantity, total: round2((Number(item.price) || 0) * quantity) };
  };
  const [pumpPick, lightPick] = await Promise.all([
    pickCatalogItem('PUMP', input.pump_item_code, input.pump_quantity),
    pickCatalogItem('LIGHTS', input.light_item_code, input.light_quantity)
  ]);
  for (const pick of [pumpPick, lightPick]) {
    if (pick && 'error' in pick) return { ok: false, error: pick.error };
  }
  const pump = pumpPick as { name: string; unitPrice: number; quantity: number; total: number } | null;
  const light = lightPick as { name: string; unitPrice: number; quantity: number; total: number } | null;
  const sumpType = input.sump_type === 'Overhead Sump' ? 'Overhead Sump' : 'Undersump';
  // A sump size the customer didn't give falls back to the calculator's own default (index.html,
  // enforceOptionRules): tank length x 18 x 18in for an Undersump, tank length x 6 x 6in for an
  // Overhead Sump - so a guessed, smaller sump can't under-quote what staff's calculator shows.
  const quoteUnit = (input.unit as string) || 'Inches';
  const standardSumpSide = (sumpType === 'Undersump' ? 18 : 6) / toInches(1, quoteUnit);
  const sumpLength = Number(input.sump_length) > 0 ? Number(input.sump_length) : Number(input.length);
  const sumpWidth = Number(input.sump_width) > 0 ? Number(input.sump_width) : standardSumpSide;
  const sumpHeight = Number(input.sump_height) > 0 ? Number(input.sump_height) : standardSumpSide;

  const payload: AquariumQuoteInput = {
    unit: (input.unit as string) || 'Inches',
    length: Number(input.length),
    width: Number(input.width),
    height: Number(input.height),
    glassThickness: (input.glass_thickness as string) || '6mm',
    temperedGlass: Boolean(input.tempered_glass),
    lowIron: Boolean(input.low_iron),
    panelGlass: Object.fromEntries(
      (Array.isArray(input.panel_glass) ? input.panel_glass as Array<{ panel: string; tempered?: boolean; low_iron?: boolean }> : [])
        .map((p) => [p.panel, { tempered: Boolean(p.tempered), lowIron: Boolean(p.low_iron) }])
    ),
    rimless: Boolean(input.rimless),
    highStrip: Boolean(input.high_strip),
    holeCount: Number(input.hole_count) || 0,
    dividerCount: Number(input.divider_count) || 0,
    enclosure: Boolean(input.enclosure),
    turtleTank: Boolean(input.turtle_tank),
    aio: Boolean(input.aio),
    stickerBackground: { enabled: Boolean(backgroundKind), allSides: Boolean(input.sticker_background_all_sides), type: backgroundKind || 'plain' },
    stickerBottom: { enabled: Boolean(bottomKind), type: bottomKind || 'plain' },
    stickerPricingSetupRows: stickerRows ?? [],
    option: 'Aquarium only',
    filtrationSump: addSump
      ? {
          enabled: true,
          type: sumpType,
          length: sumpLength,
          width: sumpWidth,
          height: sumpHeight,
          unit: (input.unit as string) || 'Inches',
          // 6mm unless the customer asked for thicker - the calculator's Sump glass dropdown (index.html)
          // and the POS's sumpGlassComboBox both default to 6mm, not the tank's glass.
          glassThickness: (input.sump_glass_thickness as string) || '6mm',
          dividerCount: Number(input.sump_divider_count) >= 1
            ? Math.round(Number(input.sump_divider_count))
            : defaultSumpDividerCount(toInches(sumpLength || 0, quoteUnit)),
          filterMedias: Boolean(input.sump_filter_media),
          piping: Boolean(input.sump_piping),
          pipingSeparateDrain: Boolean(input.sump_piping_separate_drain),
          overflowBox: Boolean(input.sump_overflow_box),
          allumTopCover: Boolean(input.sump_allum_top_cover),
          pumpPrice: pump ? pump.total : 0,
          lightPrice: light ? light.total : 0
        }
      : { enabled: false },
    stand: addStand
      ? {
          enabled: true,
          layers: Number(input.stand_layers) || 2,
          extraVerticalBraces: Number(input.stand_extra_vertical_braces) || 0,
          horizontalBraces: Number(input.stand_horizontal_braces) || 0,
          tubular: (input.stand_tubular as string) || '1x1',
          stainless: Boolean(input.stand_stainless),
          cabinet: Boolean(input.stand_cabinet),
          cabinetDoors: Number(input.stand_cabinet_doors) || 0,
          cabinetType: (input.cabinet_type as string) || 'Laminated Plywood',
          canopy: Boolean(input.canopy),
          canopyHeight: Number(input.canopy_height) || 0
        }
      : { enabled: false },
    glassPricingSetupRows: glassRows ?? [],
    glassPricingUom: 'MM',
    tubularPricingSetupRows: tubularRows ?? [],
    extraPricingSetupRows: extraRows ?? []
  };
  const result = calculateCustomAquarium(payload);

  // The sump's own price = this build minus the same build without it (index.html's
  // computeSumpUnitPrice) - its parts sit before the multipliers/round-to-10, so summing
  // components alone would under-count. Itemized like buildSumpPriceBreakdownRows: pre-multiplier
  // parts x the Low Iron 1.9, piping/top cover as-is, leftover from rounding as its own line.
  if (result.ok && addSump) {
    const noSump = calculateCustomAquarium({ ...payload, filtrationSump: { enabled: false } });
    if (noSump.ok) {
      const sumpPrice = round2(Number(result.totalPrice) - Number(noSump.totalPrice));
      const c = result.components as Record<string, number>;
      const markup = Boolean(input.low_iron) ? 1.9 : 1;
      const sumpInfo = (result.normalized as Record<string, unknown>).sump as Record<string, unknown>;
      const parts: Array<[string, number]> = [];
      if (c.sumpGlass > 0) parts.push([`Sump glass (${sumpInfo.glassThickness})`, c.sumpGlass * markup]);
      if (c.sumpDividers > 0) parts.push([`Sump dividers (${sumpInfo.dividerCount})`, c.sumpDividers * markup]);
      if (c.filterMedia > 0) parts.push([`Filter media (approx. ${sumpInfo.filterMediaKg} kg)`, c.filterMedia * markup]);
      if (c.pump > 0 && pump) parts.push([`Submersible pump - ${pump.name}${pump.quantity > 1 ? ` x${pump.quantity}` : ''}`, c.pump * markup]);
      if (c.light > 0 && light) parts.push([`Light - ${light.name}${light.quantity > 1 ? ` x${light.quantity}` : ''}`, c.light * markup]);
      if (c.overflowBox > 0) parts.push(['Overflow box', c.overflowBox * markup]);
      if (c.piping > 0) parts.push([input.sump_piping_separate_drain && sumpType === 'Overhead Sump' ?'Custom 1/2" pipe with separate drain' : 'Set of piping', c.piping]);
      if (c.allumTopCover > 0) parts.push(['Allum top cover', c.allumTopCover]);
      const remainder = round2(sumpPrice - parts.reduce((sum, p) => sum + p[1], 0));
      if (Math.abs(remainder) >= 0.01) parts.push(['Rounding', remainder]);
      result.sumpPrice = sumpPrice;
      result.sumpBreakdown = parts.map(([label, amount]) => ({ label, amount: round2(amount) }));
    }
  }

  // Ready-to-show itemized lines that always add up to totalPrice (index.html's Summary does the
  // same split) - the aquarium line is what's left after the stickers/sump/stand come out.
  if (result.ok) {
    const c = result.components as Record<string, number>;
    const sumpPrice = Number(result.sumpPrice) || 0;
    const lines: Array<{ label: string; amount: number }> = [];
    // Holes/dividers stay inside the Aquarium line (index.html's Summary does the same), but the label
    // says they're included and the per-unit prices are returned in case the customer asks.
    const includedHoles = Math.max(0, Math.round(Number(input.hole_count) || 0));
    const includedDividers = Math.max(0, Math.round(Number(input.divider_count) || 0));
    const included: string[] = [];
    if (includedHoles > 0) included.push(`${includedHoles} hole${includedHoles > 1 ? 's' : ''}`);
    if (includedDividers > 0) included.push(`${includedDividers} divider${includedDividers > 1 ? 's' : ''}`);
    // Enclosure / turtle tank multiply the whole build (holes/dividers included) by 2.1.
    const buildMultiplier = input.enclosure || input.turtle_tank ? 2.1 : 1;
    if (includedHoles > 0) result.hole_price_each = round2(((c.holes || 0) * buildMultiplier) / includedHoles);
    if (includedDividers > 0) result.divider_price_each = round2(((c.divider || 0) * buildMultiplier) / includedDividers);
    lines.push({ label: included.length > 0 ? `Aquarium (incl. ${included.join(', ')})` : 'Aquarium', amount: round2(Number(result.aquariumOnlyPrice) - (c.stickerBackground || 0) - (c.stickerBottom || 0) - sumpPrice) });
    if (c.stickerBackground > 0) lines.push({ label: `Sticker Background (${backgroundKind === 'tiles' ? 'Tiles' : 'Plain'}${input.sticker_background_all_sides ? ', all sides' : ''})`, amount: c.stickerBackground });
    if (c.stickerBottom > 0) lines.push({ label: `Sticker Bottom (${bottomKind === 'tiles' ? 'Tiles' : 'Plain'})`, amount: c.stickerBottom });
    if (sumpPrice > 0) lines.push({ label: `Sump (${sumpType})`, amount: sumpPrice });
    if ((result.normalized as Record<string, unknown>).stand) lines.push({ label: 'Stand', amount: c.stand });
    result.priceLines = lines;
  }

  // Links to the live drawing tool with the exact (already safety-adjusted) numbers, rather than
  // trying to render/send an image of it - see docs/WebAquariumCalculator/stand.html's
  // applyLinkedQuoteParams, which reads these same query params. lengthInches/widthInches are the
  // aquarium's own footprint (the stand is built to match); heightInches here is the STAND's total
  // height (result.normalized.stand.heightInches), not the aquarium's.
  const normalized = (result as { normalized?: Record<string, unknown> }).normalized;
  const stand = normalized?.stand as Record<string, unknown> | null | undefined;
  if (result.ok && stand) {
    const params = new URLSearchParams({
      length: String(normalized!.lengthInches),
      width: String(normalized!.widthInches),
      height: String(stand.heightInches),
      unit: 'Inches',
      layers: String(stand.layers),
      tubular: String(stand.tubular)
    });
    if (stand.extraVerticalBraces) params.set('extraVerticalBraces', String(stand.extraVerticalBraces));
    if (stand.horizontalBraces) params.set('horizontalBraces', String(stand.horizontalBraces));
    if (stand.stainless) params.set('stainless', '1');
    result.standDrawingUrl = `https://rspetstop.com/WebAquariumCalculator/stand.html?${params.toString()}`;
  }

  // Same idea as standDrawingUrl above, but for the aquarium itself - see
  // docs/WebAquariumCalculator/index.html's applyLinkedQuoteParams (matching field names/query
  // params). Glass thickness/tempered here are already safety-adjusted (result.normalized), so
  // the drawing always matches what the bot just quoted, even if the customer asked for something
  // the safety rules changed.
  if (result.ok && normalized) {
    const aquariumParams = new URLSearchParams({
      length: String(normalized.lengthInches),
      width: String(normalized.widthInches),
      height: String(normalized.heightInches),
      unit: 'Inches',
      glass: String(normalized.glassThickness)
    });
    if (normalized.temperedGlass) aquariumParams.set('tempered', '1');
    if (input.low_iron) aquariumParams.set('lowIron', '1');
    const panelGlassParam = ((normalized.panelGlass || []) as Array<{ key: string; tempered: boolean; lowIron: boolean }>)
      .map((panel) => `${panel.key}:${panel.tempered ? 't' : ''}${panel.lowIron ? 'l' : ''}`).join(',');
    if (panelGlassParam) aquariumParams.set('panelGlass', panelGlassParam);
    if (normalized.rimless) aquariumParams.set('rimless', '1');
    if (input.high_strip) aquariumParams.set('highStrip', '1');
    const holeCount = Math.max(0, Math.round(Number(input.hole_count) || 0));
    const dividerCount = Math.max(0, Math.round(Number(input.divider_count) || 0));
    if (holeCount > 0) aquariumParams.set('holeCount', String(holeCount));
    if (dividerCount > 0) aquariumParams.set('dividerCount', String(dividerCount));
    if (input.sealant === 'Clear' || input.sealant === 'Black') aquariumParams.set('sealant', String(input.sealant));
    const buildNotes = String(input.build_notes ?? '').trim();
    if (buildNotes) aquariumParams.set('notes', buildNotes.slice(0, 300));
    if (input.enclosure) aquariumParams.set('enclosure', '1');
    if (input.turtle_tank) aquariumParams.set('turtleTank', '1');
    if (input.aio) aquariumParams.set('aio', '1');
    if (backgroundKind) {
      aquariumParams.set('stickerBackground', backgroundKind);
      if (input.sticker_background_all_sides) aquariumParams.set('allSides', '1');
    }
    if (bottomKind) aquariumParams.set('stickerBottom', bottomKind);
    const sumpInfo = normalized.sump as Record<string, unknown> | null | undefined;
    if (sumpInfo) {
      aquariumParams.set('sumpEnabled', '1');
      aquariumParams.set('sumpType', String(sumpInfo.type));
      aquariumParams.set('sumpLength', String(sumpInfo.lengthInches));
      aquariumParams.set('sumpWidth', String(sumpInfo.widthInches));
      aquariumParams.set('sumpHeight', String(sumpInfo.heightInches));
      aquariumParams.set('sumpGlass', String(sumpInfo.glassThickness));
      aquariumParams.set('sumpDividerCount', String(sumpInfo.dividerCount));
      if (input.sump_filter_media) aquariumParams.set('filterMedias', '1');
      if (input.sump_piping) aquariumParams.set('piping', '1');
      if (input.sump_piping_separate_drain && sumpInfo.type === 'Overhead Sump') aquariumParams.set('pipingDrain', '1');
      if (input.sump_overflow_box) aquariumParams.set('overflowBox', '1');
      if (input.sump_allum_top_cover) aquariumParams.set('allumTopCover', '1');
      if (pump) {
        aquariumParams.set('pumpItem', String(input.pump_item_code).trim());
        aquariumParams.set('pumpQty', String(pump.quantity));
      }
      if (light) {
        aquariumParams.set('lightItem', String(input.light_item_code).trim());
        aquariumParams.set('lightQty', String(light.quantity));
      }
    }
    if (stand) {
      aquariumParams.set('standEnabled', '1');
      aquariumParams.set('standLayers', String(stand.layers));
      aquariumParams.set('standTubular', String(stand.tubular));
      if (stand.extraVerticalBraces) aquariumParams.set('standExtraVerticalBraces', String(stand.extraVerticalBraces));
      if (stand.horizontalBraces) aquariumParams.set('standHorizontalBraces', String(stand.horizontalBraces));
      if (stand.stainless) aquariumParams.set('standStainless', '1');
      else if (input.stand_paint === 'Black' || input.stand_paint === 'White') aquariumParams.set('standPaint', String(input.stand_paint));
      // Cabinet/Canopy too, so the customer's preview shows the same cabinet (doors) and canopy.
      if (stand.cabinet) {
        aquariumParams.set('standCabinet', '1');
        aquariumParams.set('standCabinetDoors', String(stand.cabinetDoors));
      }
      if (stand.canopy) {
        aquariumParams.set('standCanopy', '1');
        aquariumParams.set('standCanopyHeight', String(stand.canopyHeightInches));
      }
      if (stand.cabinet || stand.canopy) aquariumParams.set('standCabinetType', String(stand.cabinetType));
    }
    result.aquariumDrawingUrl = `https://rspetstop.com/WebAquariumCalculator/index.html?${aquariumParams.toString()}`;
  }

  // Never hand Alice the stand's cost breakdown (tubular footage, sheet cost / markup rates) - she
  // could repeat it to a customer. Per "remove the price breakdown for all"; item prices stay.
  if (stand) delete stand.breakdown;

  return result;
}

// ============================================================================
// BEGIN: ported verbatim from docs/WebAquariumCalculator/custom-aquarium-calculator.js
// (calculateStandaloneSticker + everything it calls) - backs compute_sticker_quote. Added per
// direct request after Alice was caught reciting stale/wrong static sticker pricing ("Paint style
// - P50/sq ft", which doesn't exist in the real pricing table) instead of an actual live lookup -
// there was previously no sticker/accessory tool at all. Source of truth is that file - if its
// pricing logic changes, re-sync this block. Same "hand-ported copy, not a shared import" caveat as
// calculateCustomAquarium above - both copies must be kept in sync manually.
// ============================================================================

const STICKER_PRICE_PER_SQFT: Record<string, number> = {
  'Tiles Sticker': 90,
  'Plain Sticker': 70,
  'Acrylic': 135,
  'Allum TopCover': 500
};
const RUBBER_STICKER_PRICE_PER_SQFT: Record<string, number> = { '3mm': 26, '6mm': 32, '10mm': 45, '12mm': 60 };
const RUBBER_STICKER_BASE_PRICE_PER_SQFT = 85;
const MARINE_PLYWOOD_PRICE_PER_SQFT: Record<string, number> = { '6mm': 90, '18mm': 185 };
const LAMINATED_PLYWOOD_PRICE_PER_SQFT: Record<string, number> = { '6mm': 125, '18mm': 210 };
// Acrylic Sump Cover = live Acrylic rate x this markup (StickerPricingSetup row 'Acrylic Sump Cover').
const ACRYLIC_SUMP_COVER_MARKUP = 1.5;

function stickerTypeHasThickness(type: string): boolean {
  return type === 'Rubber Matting' || type === 'Glass' || type === 'Marine Plywood' || type === 'Laminated Plywood';
}

interface StickerPriceLookup {
  flat: Record<string, number>;
  rubber: Record<string, number>;
  rubberBase: number;
  marinePlywood: Record<string, number>;
  laminatedPlywood: Record<string, number>;
  acrylicSumpCoverMarkup: number;
}

function buildStickerPriceLookup(rows: Array<Record<string, unknown>> | null | undefined): StickerPriceLookup {
  const flat = Object.assign({}, STICKER_PRICE_PER_SQFT);
  const rubber = Object.assign({}, RUBBER_STICKER_PRICE_PER_SQFT);
  let rubberBase = RUBBER_STICKER_BASE_PRICE_PER_SQFT;
  const marinePlywood = Object.assign({}, MARINE_PLYWOOD_PRICE_PER_SQFT);
  const laminatedPlywood = Object.assign({}, LAMINATED_PLYWOOD_PRICE_PER_SQFT);
  let acrylicSumpCoverMarkup = ACRYLIC_SUMP_COVER_MARKUP;
  const items = Array.isArray(rows) ? rows : [];

  for (const row of items) {
    const type = String((row as any).stickerType ?? (row as any).sticker_type ?? (row as any).StickerType ?? '').trim();
    const thicknessRaw = (row as any).thickness ?? (row as any).Thickness;
    const price = Number((row as any).pricePerSqFt ?? (row as any).price_per_sqft ?? (row as any).PricePerSqFt ?? 0);
    if (!type || !(price > 0)) continue;

    if (type === 'Rubber Matting') {
      if (thicknessRaw) {
        rubber[normalizeGlass(thicknessRaw)] = price;
      } else {
        rubberBase = price;
      }
    } else if (type === 'Marine Plywood' && thicknessRaw) {
      marinePlywood[normalizeGlass(thicknessRaw)] = price;
    } else if (type === 'Laminated Plywood' && thicknessRaw) {
      laminatedPlywood[normalizeGlass(thicknessRaw)] = price;
    } else if (type === 'Acrylic Sump Cover') {
      acrylicSumpCoverMarkup = price;
    } else if (Object.prototype.hasOwnProperty.call(flat, type)) {
      flat[type] = price;
    }
  }

  return { flat, rubber, rubberBase, marinePlywood, laminatedPlywood, acrylicSumpCoverMarkup };
}

function stickerPricePerSqFt(type: string, thickness: string | null, stickerLookup: StickerPriceLookup, glassLookup: Record<string, number>): number {
  const { flat, rubber, rubberBase, marinePlywood, laminatedPlywood, acrylicSumpCoverMarkup } = stickerLookup;
  const glass = glassLookup || DEFAULT_GLASS_PRICES;

  if (type === 'Acrylic Sump Cover') return flat['Acrylic'] * acrylicSumpCoverMarkup;
  if (type === 'Rubber Matting') return (thickness && rubber[thickness]) || rubberBase;
  if (type === 'Glass') return (thickness && glass[thickness]) || glass['6mm'];
  if (type === 'Marine Plywood') return (thickness && marinePlywood[thickness]) || marinePlywood['6mm'];
  if (type === 'Laminated Plywood') return (thickness && laminatedPlywood[thickness]) || laminatedPlywood['6mm'];
  return flat[type] || flat['Plain Sticker'];
}

// Length/Width only (no height) - stickers/mats/covers are flat, same as the desktop dialog.
function calculateStandaloneSticker(input: Record<string, unknown>): Record<string, unknown> {
  const options = input || {};
  const unit = (options.unit as string) || 'Inches';
  const lengthInches = toInches(options.length as number, unit);
  const widthInches = toInches(options.width as number, unit);

  if (!(lengthInches > 0) || !(widthInches > 0)) {
    return { ok: false, error: 'Please enter valid positive Length and Width.' };
  }

  const type = (options.type as string) || 'Plain Sticker';
  const hasThickness = stickerTypeHasThickness(type);
  const thickness = hasThickness ? ((options.thickness as string) || '6mm') : null;
  const isRepair = type === 'Glass' && Boolean(options.repair);
  const isTempered = type === 'Glass' && Boolean(options.tempered);

  const stickerLookup = buildStickerPriceLookup(options.stickerPricingSetupRows as Array<Record<string, unknown>>);
  const glassLookup = buildGlassPriceLookup(options.glassPricingSetupRows as Array<Record<string, unknown>>, (options.glassPricingUom as string) || 'MM');
  const areaSqFt = inchesToFeet(lengthInches) * inchesToFeet(widthInches);
  const pricePerSqFt = stickerPricePerSqFt(type, thickness, stickerLookup, glassLookup);
  let estimatedPrice = areaSqFt * pricePerSqFt;
  // Tempered glass is double the glass rate - the same 2x the custom aquarium calculator applies.
  if (isTempered) estimatedPrice *= 2;
  if (isRepair) estimatedPrice *= 2.5;

  return {
    ok: true,
    totalPrice: ceilNearest10(estimatedPrice),
    normalized: {
      unit,
      lengthInches: round2(lengthInches),
      widthInches: round2(widthInches),
      areaSqFt: round2(areaSqFt),
      type,
      thickness,
      isRepair,
      isTempered
    }
  };
}
// ============================================================================
// END: ported from custom-aquarium-calculator.js
// ============================================================================

export async function computeStickerQuote(supabase: SupabaseClient, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const [{ data: stickerRows }, { data: glassRows }] = await Promise.all([
    supabase.rpc('public_get_sticker_pricing'),
    supabase.rpc('public_get_glass_pricing')
  ]);

  const result = calculateStandaloneSticker({
    unit: (input.unit as string) || 'Inches',
    length: Number(input.length),
    width: Number(input.width),
    type: (input.type as string) || 'Plain Sticker',
    thickness: (input.thickness as string) || undefined,
    repair: Boolean(input.is_repair),
    tempered: Boolean(input.is_tempered),
    stickerPricingSetupRows: stickerRows ?? [],
    glassPricingSetupRows: glassRows ?? [],
    glassPricingUom: 'MM'
  });

  // Color (Black/White/Blue) for Plain/Tiles Sticker and Acrylic - no effect on price, just echoed
  // back so the bot carries it into the order notes (same field as the portal's Stickers quote).
  const type = String((result.normalized as Record<string, unknown> | undefined)?.type ?? '');
  if (result.ok && STICKER_COLOR_TYPES.includes(type)) {
    const color = STICKER_COLORS.find((c) => c.toLowerCase() === String(input.color ?? '').trim().toLowerCase());
    (result.normalized as Record<string, unknown>).color = color ?? null;
    if (!color) result.colorNeeded = `Ask the customer which color: ${STICKER_COLORS.join(', ')} (required before ordering; doesn't change the price).`;
  }
  return result;
}

// Sticker types that come in colors, and the only colors offered - mirrors the portal's
// Stickers quote (docs/js/gmaConversations.js CUSTOM_STICKER_COLOR_TYPES / the Color dropdown).
const STICKER_COLOR_TYPES = ['Plain Sticker', 'Tiles Sticker', 'Acrylic'];
const STICKER_COLORS = ['Black', 'White', 'Blue'];

// Sample photos per color for send_sticker_color_sample (served from docs/icons on rspetstop.com).
const STICKER_COLOR_SAMPLE_IMAGES: Record<string, string[]> = {
  Black: ['https://rspetstop.com/icons/sticker-color-black-1.jpg', 'https://rspetstop.com/icons/sticker-color-black-2.jpg'],
  White: ['https://rspetstop.com/icons/sticker-color-white-1.jpg', 'https://rspetstop.com/icons/sticker-color-white-2.jpg'],
  Blue: ['https://rspetstop.com/icons/sticker-color-blue-1.jpg', 'https://rspetstop.com/icons/sticker-color-blue-2.jpg']
};

// ============================================================================
// BEGIN: ported from docs/js/repairCalculator.js (repairRecalculate + everything it calls) - backs
// compute_repair_quote. Panel Replacement: each checked panel's own area (SAME convention as
// getGlassAreaSqFt above - Bottom = Length x Width, Front/Back = Length x Height, Left/Right =
// Width x Height) x the live glass rate (buildGlassPriceLookup, the shared lookup above - not a
// re-implementation) + a labor markup % from RepairPricingSetup, summed across every checked panel.
// Resealing/Leak Repair: estimated gallons (L x W x H / 231) picks one of five size tiers, each
// with its own configurable flat fee. Source of truth is that file - if its pricing logic changes,
// re-sync this block. Same hand-ported-copy caveat as calculateCustomAquarium/
// calculateStandaloneSticker above - both copies must be kept in sync manually.
// Glass type (before the labor markup): Regular 1x, Tempered 2x, Low Iron 1.7x, Low Iron + Tempered
// 3.4x. When the aquarium's HEIGHT is 36 inches or more, every replacement panel is tempered:
// Regular -> Tempered, Low Iron -> Low Iron + Tempered. Length/width don't trigger it.
// ============================================================================

const REPAIR_GLASS_TYPES: Record<string, { label: string; multiplier: number; temperedAs?: string }> = {
  regular: { label: 'Regular', multiplier: 1, temperedAs: 'tempered' },
  tempered: { label: 'Tempered', multiplier: 2 },
  low_iron: { label: 'Low Iron', multiplier: 1.7, temperedAs: 'low_iron_tempered' },
  low_iron_tempered: { label: 'Low Iron + Tempered', multiplier: 2 * 1.7 }
};
const REPAIR_TEMPERED_MIN_INCHES = 36;

const REPAIR_PANEL_LOCATIONS = ['Bottom', 'Front', 'Back', 'Left', 'Right'];

const REPAIR_RESEAL_TIERS: Array<{ maxGallons: number; label: string; settingKey: string }> = [
  { maxGallons: 20, label: 'up to 20 gal', settingKey: 'resealingSmallFee' },
  { maxGallons: 50, label: '21-50 gal', settingKey: 'resealingMediumFee' },
  { maxGallons: 100, label: '51-100 gal', settingKey: 'resealingLargeFee' },
  { maxGallons: 150, label: '101-150 gal', settingKey: 'resealingXlFee' },
  { maxGallons: Infinity, label: '151+ gal (monster tank)', settingKey: 'resealingMonsterFee' }
];

function repairResealTierFor(gallons: number): { maxGallons: number; label: string; settingKey: string } {
  return REPAIR_RESEAL_TIERS.find((tier) => gallons <= tier.maxGallons) || REPAIR_RESEAL_TIERS[REPAIR_RESEAL_TIERS.length - 1];
}

// Same convention as getGlassAreaSqFt: Bottom = Length x Width, Front/Back = Length x Height, Left/Right = Width x Height.
function repairPanelDims(panel: string, lengthInches: number, widthInches: number, heightInches: number): { width: number; height: number } {
  if (panel === 'Bottom') return { width: lengthInches, height: widthInches };
  if (panel === 'Front' || panel === 'Back') return { width: lengthInches, height: heightInches };
  return { width: widthInches, height: heightInches }; // Left / Right
}

function calculateRepairQuote(input: Record<string, unknown>): Record<string, unknown> {
  const options = input || {};
  const unit = (options.unit as string) || 'Inches';
  const lengthInches = toInches(options.length as number, unit);
  const widthInches = toInches(options.width as number, unit);
  const heightInches = toInches(options.height as number, unit);

  if (!(lengthInches > 0) || !(widthInches > 0) || !(heightInches > 0)) {
    return { ok: false, error: 'Please enter valid positive overall Length, Width, and Height for the aquarium.' };
  }

  const repairType = (options.repairType as string) === 'reseal' ? 'reseal' : 'panel';
  const setup = (options.repairPricingSetup || {}) as Record<string, number>;
  const glassLookup = (options.glassLookup || {}) as Record<string, number>;

  if (repairType === 'panel') {
    const panels = Array.isArray(options.panels)
      ? (options.panels as string[]).filter((p) => REPAIR_PANEL_LOCATIONS.includes(p))
      : [];
    if (panels.length === 0) {
      return { ok: false, error: 'Please specify at least one damaged panel (Bottom, Front, Back, Left, or Right).' };
    }
    const thickness = normalizeGlass((options.glassThickness as string) || '6mm');
    const glassType = REPAIR_GLASS_TYPES[options.glassType as string] || REPAIR_GLASS_TYPES.regular;
    const baseRate = glassLookup[thickness] || DEFAULT_GLASS_PRICES[thickness] || 0;
    const markupPercent = Number(setup.panelReplacementMarkupPercent) || 20;

    let total = 0;
    const breakdown: Array<Record<string, unknown>> = [];
    for (const panel of panels) {
      const { width, height } = repairPanelDims(panel, lengthInches, widthInches, heightInches);
      const areaSqFt = (width * height) / 144;
      const forcedTempered = Boolean(glassType.temperedAs) && heightInches >= REPAIR_TEMPERED_MIN_INCHES;
      const panelType = forcedTempered ? REPAIR_GLASS_TYPES[glassType.temperedAs as string] : glassType;
      const glassCost = areaSqFt * baseRate * panelType.multiplier;
      const markup = glassCost * (markupPercent / 100);
      const price = glassCost + markup;
      total += price;
      breakdown.push({
        panel, widthInches: round2(width), heightInches: round2(height), areaSqFt: round2(areaSqFt), price: round2(price),
        glassType: panelType.label,
        ...(forcedTempered ? { temperedRequired: 'The aquarium is 36 inches or taller, so replacement glass must be tempered for safety.' } : {})
      });
    }

    return {
      ok: true,
      repairType: 'panel',
      totalPrice: round2(total),
      normalized: {
        unit,
        lengthInches: round2(lengthInches),
        widthInches: round2(widthInches),
        heightInches: round2(heightInches),
        glassThickness: thickness,
        glassType: glassType.label,
        panels: breakdown
      }
    };
  }

  // Resealing / Leak Repair - priced by tank size tier, not per-panel.
  const gallons = cubicInchesToGallons(lengthInches * widthInches * heightInches);
  const tier = repairResealTierFor(gallons);
  const total = Number(setup[tier.settingKey]) || 0;

  return {
    ok: true,
    repairType: 'reseal',
    totalPrice: round2(total),
    normalized: {
      unit,
      lengthInches: round2(lengthInches),
      widthInches: round2(widthInches),
      heightInches: round2(heightInches),
      estimatedGallons: Math.round(gallons),
      tierLabel: tier.label
    }
  };
}

export async function computeRepairQuote(supabase: SupabaseClient, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const [{ data: glassRows }, { data: setupRows }] = await Promise.all([
    supabase.rpc('public_get_glass_pricing'),
    supabase.rpc('public_get_repair_pricing_setup')
  ]);

  const glassLookup = buildGlassPriceLookup(glassRows ?? [], 'MM');
  const setupRow = (Array.isArray(setupRows) ? setupRows[0] : setupRows) as Record<string, unknown> | undefined;
  const repairPricingSetup = {
    panelReplacementMarkupPercent: Number(setupRow?.panel_replacement_markup_percent) || 20,
    resealingSmallFee: Number(setupRow?.resealing_flat_fee) || 500,
    resealingMediumFee: Number(setupRow?.resealing_medium_fee) || 800,
    resealingLargeFee: Number(setupRow?.resealing_large_fee) || 1200,
    resealingXlFee: Number(setupRow?.resealing_xl_fee) || 1800,
    resealingMonsterFee: Number(setupRow?.resealing_monster_fee) || 2500
  };

  return calculateRepairQuote({
    unit: (input.unit as string) || 'Inches',
    length: Number(input.length),
    width: Number(input.width),
    height: Number(input.height),
    repairType: (input.repair_type as string) || 'panel',
    panels: Array.isArray(input.panels) ? input.panels : [],
    glassThickness: (input.glass_thickness as string) || '6mm',
    glassType: (input.glass_type as string) || 'regular',
    glassLookup,
    repairPricingSetup
  });
}
// ============================================================================
// END: ported from repairCalculator.js
// ============================================================================

export async function computeDeliveryQuote(supabase: SupabaseClient, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const location = String(input.origin_location ?? '').trim();
  const destinationAddress = String(input.destination_address ?? '').trim();
  // A customer's map pin (pin-location.html) - measured to the exact spot instead of geocoding the text.
  const destLat = Number(input.destination_latitude);
  const destLng = Number(input.destination_longitude);
  const hasPin = input.destination_latitude != null && input.destination_longitude != null
    && Number.isFinite(destLat) && Number.isFinite(destLng);
  if (!location || (!destinationAddress && !hasPin)) {
    return { error: 'Need both a branch (Amaya or GMA) and a delivery address.' };
  }

  const { data: warehouseRows } = await supabase.rpc('public_get_warehouse_location', { p_location: location });
  const origin = warehouseRows?.[0] as { address: string; latitude: number; longitude: number } | undefined;
  if (!origin) {
    return { error: `No branch location found matching "${location}".` };
  }

  const { data: settingsRows } = await supabase.rpc('public_get_delivery_quote_settings');
  const settings: Record<string, string> = Object.fromEntries(
    (settingsRows ?? []).map((r: { setting_key: string; setting_value: string }) => [r.setting_key, r.setting_value])
  );
  const baseFee = Number(settings.DELIVERY_BASE_FEE ?? 0);
  const ratePerKm = Number(settings.DELIVERY_RATE_PER_KM ?? 0);
  const flatTollFee = Number(settings.DELIVERY_TOLL_FEE ?? 0);
  // Floor on base + distance (before toll) - same rule as docs/js/deliveryQuote.js and orderNow.js.
  const minFee = Number(settings.DELIVERY_MIN_FEE ?? 0) || 0;

  const routesApiKey = Deno.env.get('GOOGLE_ROUTES_API_KEY');
  if (!routesApiKey) {
    return { error: 'Delivery estimation is not configured yet - ask staff to set this up.' };
  }

  let data: any;
  try {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': routesApiKey,
        'X-Goog-FieldMask': 'routes.travelAdvisory.tollInfo,routes.distanceMeters'
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: origin.latitude, longitude: origin.longitude } } },
        destination: hasPin
          ? { location: { latLng: { latitude: destLat, longitude: destLng } } }
          : { address: destinationAddress },
        travelMode: 'DRIVE',
        extraComputations: ['TOLLS']
      })
    });
    data = await res.json();
    if (!res.ok) {
      return { error: data?.error?.message || 'Could not calculate distance for that address.' };
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Could not reach the mapping service.' };
  }

  const route = data?.routes?.[0];
  if (!route?.distanceMeters) {
    return { error: 'Could not find a driving route to that address - ask the customer to double check it.' };
  }
  const distanceKm = route.distanceMeters / 1000;

  // Google's tollInfo semantics: absent = no tolls expected on the route; present but with no
  // estimatedPrice = the route has tolls but Google doesn't know the price (common for PH
  // expressways). Only that second case gets the flat DELIVERY_TOLL_FEE - previously a toll-free
  // route (e.g. GMA/Amaya -> General Trias via Governor's Drive) was charged the flat fee too.
  const tollInfo = route?.travelAdvisory?.tollInfo;
  const priceObj = tollInfo?.estimatedPrice?.[0];
  const googleToll = priceObj ? Number(priceObj.units || 0) + (priceObj.nanos || 0) / 1e9 : null;
  const tollAmount = googleToll ?? (tollInfo ? flatTollFee : 0);
  const tollSource = googleToll !== null ? 'google' : tollInfo ? 'flat' : 'none';

  const estimatedFee = Math.max(baseFee + ratePerKm * distanceKm, minFee) + tollAmount;

  return {
    ok: true,
    originBranch: location,
    originAddress: origin.address,
    distanceKm: Math.round(distanceKm * 10) / 10,
    tollAmount,
    tollSource,
    estimatedFee: Math.round(estimatedFee)
  };
}

// Backs the compute_lalamove_quote tool - gets a REAL price from Lalamove's own Quotation API (via
// the delivery-lalamove-quote Edge Function, the same signing proxy docs/js/deliveryQuote.js and
// orderNow.js already use), rather than an in-house formula. Unlike computeDeliveryQuote (which
// hands Google's Routes API a plain destination address string), Lalamove's API needs the
// destination as resolved lat/lng, so this geocodes it first - reusing GOOGLE_ROUTES_API_KEY, since
// Geocoding API is a standard Maps Platform API that's normally enabled alongside Routes API on the
// same Google Cloud key. region=ph biases ambiguous/informal PH addresses toward the right match.
//
// IMPORTANT: the Geocoding API always returns a "status" field even on failure (REQUEST_DENIED,
// OVER_QUERY_LIMIT, INVALID_REQUEST, UNKNOWN_ERROR) - those mean the KEY/quota/config is broken,
// not that the address is bad, and must never be reported to the customer as "couldn't find your
// address" (that previously happened here - the old code only checked results[0], so a REQUEST_DENIED
// response silently looked identical to a genuine zero-result and Alice kept blaming valid addresses).
// Only a real ZERO_RESULTS is an actual bad-address case.
async function geocodeAddress(address: string, apiKey: string): Promise<{ lat: number; lng: number } | null> {
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&region=ph&key=${apiKey}`;
  const res = await fetch(url);
  const data = await res.json();
  if (data?.status && data.status !== 'OK' && data.status !== 'ZERO_RESULTS') {
    // Logs only the last 6 chars of the key (never the full secret) so staff can confirm in
    // Google Cloud Console whether this is actually the same key they just edited - a
    // REQUEST_DENIED that persists after adding Geocoding API to a key's restrictions usually
    // means the wrong key got edited (projects often have a separate frontend Maps/Places key).
    console.error(`geocodeAddress service error for "${address}" (key ...${apiKey.slice(-6)}): ${data.status} - ${data.error_message ?? 'no detail'}`);
    throw new Error('GEOCODE_SERVICE_ERROR');
  }
  const loc = data?.results?.[0]?.geometry?.location;
  return loc ? { lat: loc.lat, lng: loc.lng } : null;
}

// Strict Geocoding API often can't resolve a full informal PH address in one run-on string (e.g.
// "blk 6 lot 7 brgy luzviminda 2 dasmarinas cavite") even though the exact same barangay resolves
// fine on its own - the store's own Places Autocomplete widget (docs/js/deliveryQuote.js,
// GOOGLE_MAPS_API_KEY) shows this: it happily matches "brgy luzviminda 2 dasmarinas" to "Brgy
// Luzviminda II Hall". So when the full address comes back empty, retry with just the
// barangay-and-up portion (or, lacking a barangay marker, the last few words = city/province) -
// good enough for an approximate Lalamove fee, better than refusing and blaming a valid address.
function simplifyToHighLevelAddress(address: string): string | null {
  const brgyMatch = address.match(/\b(?:brgy\.?|barangay)\b.*/i);
  if (brgyMatch && brgyMatch[0].trim().toLowerCase() !== address.trim().toLowerCase()) {
    return brgyMatch[0].trim();
  }
  const words = address.trim().split(/\s+/);
  return words.length > 3 ? words.slice(-3).join(' ') : null;
}

async function geocodeAddressWithFallback(
  address: string,
  apiKey: string
): Promise<{ lat: number; lng: number; approximate: boolean } | null> {
  const exact = await geocodeAddress(address, apiKey);
  if (exact) return { ...exact, approximate: false };

  const simplified = simplifyToHighLevelAddress(address);
  if (!simplified) return null;
  const approx = await geocodeAddress(simplified, apiKey);
  return approx ? { ...approx, approximate: true } : null;
}

export async function computeLalamoveQuote(supabase: SupabaseClient, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const location = String(input.origin_location ?? '').trim();
  const destinationAddress = String(input.destination_address ?? '').trim();
  const vehicleType = String(input.vehicle_type ?? '').trim();
  // A customer's map pin (pin-location.html) - quoted to the exact spot, no geocoding.
  const pinLat = Number(input.destination_latitude);
  const pinLng = Number(input.destination_longitude);
  const hasPin = input.destination_latitude != null && input.destination_longitude != null
    && Number.isFinite(pinLat) && Number.isFinite(pinLng);
  if (!location || (!destinationAddress && !hasPin) || !vehicleType) {
    return { error: 'Need a branch (Amaya or GMA), a delivery address, and a vehicle type.' };
  }

  const { data: warehouseRows } = await supabase.rpc('public_get_warehouse_location', { p_location: location });
  const origin = warehouseRows?.[0] as { address: string; latitude: number; longitude: number } | undefined;
  if (!origin) {
    return { error: `No branch location found matching "${location}".` };
  }

  const routesApiKey = Deno.env.get('GOOGLE_ROUTES_API_KEY');
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!routesApiKey || !supabaseUrl || !serviceRoleKey) {
    return { error: 'Lalamove quoting is not configured yet - ask staff to set this up.' };
  }

  let destLatLng: { lat: number; lng: number; approximate: boolean } | null;
  try {
    destLatLng = hasPin
      ? { lat: pinLat, lng: pinLng, approximate: false }
      : await geocodeAddressWithFallback(destinationAddress, routesApiKey);
  } catch (err) {
    if (err instanceof Error && err.message === 'GEOCODE_SERVICE_ERROR') {
      return {
        error:
          'The mapping service itself failed (not the address - do not ask the customer to retype or clarify it). Tell them there\'s a technical issue getting the Lalamove quote right now and call escalate_to_staff so a team member can follow up with the quote manually.'
      };
    }
    return { error: err instanceof Error ? err.message : 'Could not reach the mapping service.' };
  }
  if (!destLatLng) {
    return {
      error:
        'Could not find that delivery address, even after trying just the barangay/city portion - ask the customer for a nearby landmark or a more complete street/barangay name.'
    };
  }

  let quote: Record<string, unknown>;
  try {
    const res = await fetch(`${supabaseUrl}/functions/v1/delivery-lalamove-quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${serviceRoleKey}`, 'apikey': serviceRoleKey },
      body: JSON.stringify({
        origin: { lat: origin.latitude, lng: origin.longitude, address: origin.address },
        destination: { lat: destLatLng.lat, lng: destLatLng.lng, address: destinationAddress || `${destLatLng.lat},${destLatLng.lng}` },
        serviceType: vehicleType
      })
    });
    quote = await res.json();
    if (!res.ok) {
      return { error: (quote?.error as string) || 'Could not get a Lalamove quote for that route.' };
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'Could not reach Lalamove.' };
  }

  const distanceMeters = quote.distanceMeters as number | null;
  return {
    ok: true,
    originBranch: location,
    originAddress: origin.address,
    vehicleType: quote.serviceType,
    requestedVehicleType: vehicleType,
    distanceKm: distanceMeters != null ? Math.round((distanceMeters / 1000) * 10) / 10 : null,
    total: quote.total,
    currency: quote.currency || 'PHP',
    ...(destLatLng.approximate
      ? {
          approximate: true,
          approximateNote:
            'The exact address did not resolve - this fee is estimated from the barangay/area level only. Tell the customer it\'s approximate and may change slightly once staff confirm the exact pin/landmark.'
        }
      : {})
  };
}

// Backs the get_driver_location tool - a first pass at letting the chatbot answer "where is the
// driver?" using the live GPS feed from driver-app/ (see supabase_driver_locations_table.sql).
// Deliberately NOT tied to a specific order/customer yet (see that tool's description) - just
// reports whichever driver(s) are currently tracking, per direct request to test this capability
// before wiring it to real order/delivery-stop matching.
export async function computeDriverLocation(supabase: SupabaseClient, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data: rows, error } = await supabase.rpc('public_get_active_driver_locations');
  if (error) return { error: `Could not check driver location: ${error.message}` };

  const driver = (rows ?? [])[0] as
    | { display_name: string; latitude: number; longitude: number; recorded_at_utc: string; updated_at_utc: string }
    | undefined;
  if (!driver) {
    return { error: 'No driver is currently out and tracking right now.' };
  }

  const minutesSinceUpdate = Math.max(0, Math.round((Date.now() - new Date(driver.updated_at_utc).getTime()) / 60000));
  const result: Record<string, unknown> = {
    ok: true,
    driverDisplayName: driver.display_name,
    minutesSinceUpdate,
    latitude: driver.latitude,
    longitude: driver.longitude,
    // Primary link to share - a real live-updating page (docs/track-driver.html, public/anon, no
    // login) rather than a static coordinate snapshot, so the customer sees the driver actually
    // move if they keep the page open. Backed by the same public_get_active_driver_locations RPC
    // this tool itself calls, plus a Realtime subscription on DriverLocations for live updates.
    liveTrackingUrl: 'https://rspetstop.com/track-driver.html',
    // Secondary/fallback - a plain snapshot pin at the driver's position at the moment of this
    // reply, in case the customer wants to open it directly in Google Maps/Waze instead.
    mapsUrl: `https://www.google.com/maps?q=${driver.latitude},${driver.longitude}`
  };

  const destinationAddress = String(input.destination_address ?? '').trim();
  if (!destinationAddress) {
    return result;
  }

  const routesApiKey = Deno.env.get('GOOGLE_ROUTES_API_KEY');
  if (!routesApiKey) {
    result.etaError = 'Distance/ETA is not configured yet - just share the last-checked-in time.';
    return result;
  }

  try {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': routesApiKey,
        'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters'
      },
      body: JSON.stringify({
        origin: { location: { latLng: { latitude: driver.latitude, longitude: driver.longitude } } },
        destination: { address: destinationAddress },
        travelMode: 'DRIVE'
      })
    });
    const data = await res.json();
    if (!res.ok) {
      result.etaError = data?.error?.message || 'Could not calculate distance to that address.';
      return result;
    }
    const route = data?.routes?.[0];
    if (!route?.distanceMeters) {
      result.etaError = 'Could not find a driving route to that address - ask the customer to double check it.';
      return result;
    }
    result.distanceKm = Math.round((route.distanceMeters / 1000) * 10) / 10;
    result.etaMinutes = Math.round(Number(String(route.duration ?? '0s').replace('s', '')) / 60);
  } catch (err) {
    result.etaError = err instanceof Error ? err.message : 'Could not reach the mapping service.';
  }

  return result;
}

// Backs the send_item_image tool when NOT in sandbox mode - sent as its own Messenger message
// (Facebook has no "text with inline image" concept). Returns false on failure so executeTool can
// tell Claude the send didn't actually work, instead of the model wrongly assuring the customer a
// photo is on its way.
export async function sendMessengerImage(psid: string, imageUrl: string, pageAccessToken: string, graphVersion: string): Promise<boolean> {
  const url = `https://graph.facebook.com/${graphVersion}/me/messages?access_token=${pageAccessToken}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      recipient: { id: psid },
      message: { attachment: { type: 'image', payload: { url: imageUrl, is_reusable: true } } },
      messaging_type: 'RESPONSE'
    })
  });
  if (!res.ok) {
    console.error(`Messenger image send failed (${res.status}): ${await res.text()}`);
    return false;
  }
  return true;
}

// Backs the react_to_message tool - same Messenger sender_action 'react' as staff reactions
// (chatbot-staff-reply's handleReact). Facebook rejected the name form ("love"), so the emoji is
// tried first, with and without the U+FE0F variation selector.
// The bot only gets ❤️ / 😆 / 😢 (owner's call - no 👍 or 😮, use ❤️ instead).
export const REACTION_EMOJI: Record<string, string> = { love: '❤️', smile: '😆', sad: '😢' };

export async function sendMessengerReaction(psid: string, mid: string, emoji: string, pageAccessToken: string, graphVersion: string): Promise<boolean> {
  const url = `https://graph.facebook.com/${graphVersion}/me/messages?access_token=${pageAccessToken}`;
  for (const value of [...new Set([emoji, emoji.replace(/️/g, '')])]) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: { id: psid }, sender_action: 'react', payload: { message_id: mid, reaction: value } })
    });
    if (res.ok) return true;
    const bodyText = await res.text();
    console.error(`Messenger reaction failed (${res.status}): ${bodyText.slice(0, 300)}`);
    if (!/reaction provided is invalid/i.test(bodyText)) return false;
  }
  return false;
}

// --- Order privacy --------------------------------------------------------------------------------
// Per "dont let the customer see [other customers' data]": the order tools (get_order_status, the delivery
// scheduling tools) only answer about orders that belong to THIS chat - otherwise anyone could type
// another order number (they count up: AO-00012, AO-00013...) and read that customer's name, address,
// items and delivery date, or book a delivery on it. An order belongs to the chat when it was created
// from it (AutomatedOrders.GmaPsid), or its mobile number matches the one saved for this chat
// (ChatbotConversations.CustomerPhone - Vic asks for it and saves it with save_customer_info).
// Staff channels (Portal Chat, Telegram) and the sandbox stay unrestricted.
const STAFF_PSID_PREFIXES = ['portal-chat:', 'telegram:'];

// ORDER POLICIES: "Any change to an order after it is confirmed costs PHP 150" (modify_order's change requests).
const ORDER_CHANGE_FEE = 150;
// Wholesale pricing minimum per transaction (WHOLESALE PRICING rule) - sum of quantity x wholesale
// price over the wholesale-priced lines only. Enforced in buildBotOrderLines.
const WHOLESALE_MIN_TOTAL = 5000;

// Short order-policy note sent in the chat with every new order's receipt (the bot's create_order reply and
// the payment-screenshot receipt in facebook-messenger-webhook) - per "yes please can you add that?" (send the
// policy via Vic, not only on the receipt page). Keep in step with ORDER POLICIES in buildSystemPrompt and
// docs/js/orderDocument.js.
export const ORDER_POLICY_NOTE =
  '📝 Please note: payments are non-refundable (no returns/refunds), and customized items can\'t be exchanged - ' +
  'so please check every detail before confirming. ' +
  `Once your order is confirmed, any change to it costs ₱${ORDER_CHANGE_FEE}. ` +
  'Items must be claimed within 30 days of confirmation - after that there\'s a ₱250/day storage fee, ' +
  'and unclaimed items after 40 days may be cancelled without refund.';

// What's paid on an order, including Xendit payments, for get_order_status (test payments left out -
// sql/supabase_chatbot_order_payment_status.sql). payLink only appears when customers can really pay online.
// Best-effort: a failure here never hides the status.
async function getOrderPayment(supabase: any, orderRef: string): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase.rpc('_chatbot_order_payment_status', { p_order_ref: orderRef });
  if (error || !data) return null;
  const { pay_link_ok, ...payment } = data;
  return pay_link_ok ? { ...payment, payLink: `https://www.rspetstop.com/pay.html?order=${encodeURIComponent(data.order_ref)}` } : payment;
}

// The customer's order status page link (docs/order-status.html, sql/supabase_order_status_page.sql) - a random
// token, not the order number, same link every time for the order. Only called after the order is verified as
// this chat's. Best-effort: undefined when the SQL isn't run yet, never hides the status.
async function getOrderStatusUrl(supabase: any, orderRef: string): Promise<string | undefined> {
  const { data, error } = await supabase.rpc('_order_status_link', { p_kind: 'online', p_order_ref: orderRef });
  if (error || !data) return undefined;
  return `https://rspetstop.com/order-status.html?t=${encodeURIComponent(String(data))}`;
}

// The bot's name as the order's creator / Sales Staff on invoices and receipts: website Alice, else Vic.
function botStaffName(psid: string): string {
  return psid.startsWith('web:') ? 'Alice' : 'Vic';
}

export const ORDER_NOT_VERIFIED_RESULT = JSON.stringify({
  verified: false,
  message: 'This order is not linked to this chat, so its details can\'t be shared yet. Ask the customer for the mobile number used on the order, save it with save_customer_info, then call this tool again. If it still doesn\'t match, say you can\'t find that order on their account and ask them to message from the account that placed it or wait for staff - never reveal anything about the order (not even its name or status).'
});

// A walk-in saved without a real contact number - nothing the customer says can verify it.
const WALKIN_NO_CONTACT_RESULT = JSON.stringify({
  verified: false,
  message: 'This is an in-store order saved without the customer\'s contact number, so it can\'t be matched to this chat and its details can\'t be shared. Don\'t ask for the number again. Tell the customer you\'ve passed it to our team, who will check that order and reply here, then call escalate_to_staff with the order number and what they want to know. Never reveal anything about the order.'
});

function phoneKey(phone: unknown): string {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : '';
}

// Proof the customer accepted the order as written, for "that's not what I ordered" complaints
// (HANDLING COMPLAINTS) - the chat's own YES often scrolled out of the 20-message history by then.
// receiptConfirmedAt: their YES to the itemized receipt (supabase_gma_conversation_receipt_confirmation.sql);
// deliveredAt: the delivery stop marked done (supabase_delivery_stop_done_post.sql). Best-effort - nulls on any error.
async function getOrderAcceptance(supabase: SupabaseClient, ids: string[]) {
  const list = [...new Set(ids.filter(Boolean))];
  const ph = (v: unknown) => (v ? new Date(String(v)).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) : null);
  try {
    const [byNo, byReceipt] = await Promise.all([
      supabase.from('AutomatedOrders').select('OrderNo, PancakeReceiptNo, CreatedAtUtc, ReceiptConfirmationRequestedAtUtc, ReceiptConfirmedAtUtc').in('OrderNo', list).limit(1),
      supabase.from('AutomatedOrders').select('OrderNo, PancakeReceiptNo, CreatedAtUtc, ReceiptConfirmationRequestedAtUtc, ReceiptConfirmedAtUtc').in('PancakeReceiptNo', list).limit(1)
    ]);
    const ao = (byNo.data?.[0] ?? byReceipt.data?.[0]) as Record<string, unknown> | undefined;
    const onlineIds = [...new Set([...list, String(ao?.PancakeReceiptNo ?? '')].filter(Boolean))];
    const refs = [...new Set([...onlineIds, String(ao?.OrderNo ?? '')].filter(Boolean))];
    const [{ data: online }, { data: acks }] = await Promise.all([
      supabase.from('OnlineOrders').select('DeliveredAtUtc').in('OrderID', onlineIds).not('DeliveredAtUtc', 'is', null).limit(1),
      // Customer's replies right after a receipt link was sent (supabase_chatbot_receipt_acknowledgements.sql;
      // logged by facebook-messenger-webhook). Missing table -> just no data.
      supabase.from('ReceiptAcknowledgements').select('ReceiptSentAtUtc, SentByRole, Replies').in('OrderRef', refs).order('ReceiptSentAtUtc', { ascending: false }).limit(1)
    ]);
    const ack = acks?.[0] as Record<string, unknown> | undefined;
    return {
      orderPlacedAt: ph(ao?.CreatedAtUtc),
      receiptSentForConfirmationAt: ph(ao?.ReceiptConfirmationRequestedAtUtc),
      receiptConfirmedByCustomerAt: ph(ao?.ReceiptConfirmedAtUtc),
      deliveredAt: ph((online?.[0] as Record<string, unknown> | undefined)?.DeliveredAtUtc),
      receiptAcknowledgement: ack
        ? { receiptLinkSentAt: ph(ack.ReceiptSentAtUtc), sentBy: ack.SentByRole === 'staff' ? 'staff' : 'bot', customerRepliesAfter: ack.Replies }
        : null
    };
  } catch {
    return { orderPlacedAt: null, receiptSentForConfirmationAt: null, receiptConfirmedByCustomerAt: null, deliveredAt: null, receiptAcknowledgement: null };
  }
}

// orderIds: what the customer typed plus anything it resolved to (e.g. a POS receipt no. -> OrderID).
export async function orderBelongsToChat(supabase: SupabaseClient, psid: string, orderIds: string[], simulate = false): Promise<boolean> {
  if (simulate || STAFF_PSID_PREFIXES.some((p) => psid.startsWith(p))) return true;
  const ids = [...new Set(orderIds.map((id) => String(id ?? '').trim()).filter(Boolean))];
  if (!ids.length) return false;

  const [byNo, byReceipt, online, conv] = await Promise.all([
    supabase.from('AutomatedOrders').select('GmaPsid, CustomerPhone, PancakeReceiptNo').in('OrderNo', ids),
    supabase.from('AutomatedOrders').select('GmaPsid, CustomerPhone, PancakeReceiptNo').in('PancakeReceiptNo', ids),
    // OnlineOrders has no CustomerPhone - selecting it errored, so no Online/Walk-in order ever verified by phone.
    supabase.from('OnlineOrders').select('OrderID, ShippingPhone, WalkinCustomerPhone').in('OrderID', ids),
    supabase.from('ChatbotConversations').select('CustomerPhone').eq('Psid', psid).maybeSingle()
  ]);
  const automated = [...(byNo.data ?? []), ...(byReceipt.data ?? [])] as Array<Record<string, unknown>>;
  if (automated.some((a) => a.GmaPsid === psid)) return true;

  const chatPhone = phoneKey(conv.data?.CustomerPhone);
  if (!chatPhone) return false;
  const orderPhones = [
    ...automated.map((a) => a.CustomerPhone),
    ...((online.data ?? []) as Array<Record<string, unknown>>).flatMap((o) => [o.ShippingPhone, o.WalkinCustomerPhone])
  ].map(phoneKey).filter(Boolean);
  return orderPhones.includes(chatPhone);
}

// --- Pinned-location deliveries for GMA orders (sql/supabase_gma_pin_delivery_booking.sql) -----------
// A GMA order (AutomatedOrders - created by Vic or staff from a chat, draft or confirmed) carries the
// customer's map pin once they send one (DeliveryLatitude/Longitude). get_delivery_scheduling_options /
// schedule_delivery_date quote its fee from that pin and book through service_book_delivery_from_pin
// (moves an existing stop instead of adding a second one; fee goes on the stop and the order).
interface GmaOrderRow {
  OrderNo: string;
  Status: string | null;
  FulfillmentType: string | null;
  Location: string | null;
  DeliveryAddress: string | null;
  DeliveryFee: number | null;
  DeliveryLatitude: number | null;
  DeliveryLongitude: number | null;
  DeliveryLandmark: string | null;
  PancakeReceiptNo: string | null;
}

async function findGmaOrder(supabase: SupabaseClient, orderNo: string): Promise<GmaOrderRow | null> {
  const cols = 'OrderNo, Status, FulfillmentType, Location, DeliveryAddress, DeliveryFee, DeliveryLatitude, DeliveryLongitude, DeliveryLandmark, PancakeReceiptNo';
  const { data: byNo } = await supabase.from('AutomatedOrders').select(cols).eq('OrderNo', orderNo).maybeSingle();
  if (byNo) return byNo as GmaOrderRow;
  const { data: byReceipt } = await supabase.from('AutomatedOrders').select(cols).eq('PancakeReceiptNo', orderNo).limit(1).maybeSingle();
  return (byReceipt as GmaOrderRow) ?? null;
}

function manilaToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
}

// Same rule as public_get_delivery_scheduling_options: the next 5 days from 2 days out, no Mondays,
// no holiday closure dates (ChatbotAiSettings.StoreClosures, sql/supabase_store_closures.sql).
async function nextDeliveryDates(supabase: SupabaseClient, count = 5): Promise<string[]> {
  const { data: settings } = await supabase.from('ChatbotAiSettings').select('StoreClosures').eq('Id', 1).maybeSingle();
  const closures = readStoreClosures(settings);
  const dates: string[] = [];
  const d = new Date(`${manilaToday()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 2);
  for (let guard = 0; dates.length < count && guard < 60; guard++) {
    const key = d.toISOString().slice(0, 10);
    if (d.getUTCDay() !== 1 && !isStoreClosedOn(closures, key)) dates.push(key);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return dates;
}

// Fee for a GMA order from its branch: to the customer's pin when there is one, else to its typed address.
// pinOverride: a not-yet-confirmed new pin (pendingPinFor), to quote what the fee WOULD become.
async function gmaOrderDeliveryFee(
  supabase: SupabaseClient,
  order: GmaOrderRow,
  pinOverride: { lat: number; lng: number } | null = null
): Promise<{ fee: number; measuredTo: 'pin' | 'address'; distanceKm: unknown } | null> {
  const lat = pinOverride?.lat ?? order.DeliveryLatitude;
  const lng = pinOverride?.lng ?? order.DeliveryLongitude;
  const hasPin = lat != null && lng != null;
  if (!hasPin && !order.DeliveryAddress) return null;
  const quote = await computeDeliveryQuote(supabase, {
    origin_location: order.Location === 'Amaya' ? 'Amaya' : 'GMA',
    destination_address: order.DeliveryAddress ?? '',
    ...(hasPin ? { destination_latitude: Number(lat), destination_longitude: Number(lng) } : {})
  });
  return quote.ok ? { fee: Number(quote.estimatedFee), measuredTo: hasPin ? 'pin' : 'address', distanceKm: quote.distanceKm } : null;
}

// A re-pin sent after the order was already booked waits here (ChatbotLocationRequests.NeedsConfirmation)
// until the customer confirms it in this chat - a forwarded link can't move a booked delivery on its own.
async function pendingPinFor(supabase: SupabaseClient, psid: string, orderNo: string) {
  const { data } = await supabase
    .from('ChatbotLocationRequests')
    .select('Token, Latitude, Longitude, Address, Notes')
    .eq('Psid', psid)
    .eq('AppliedOrderNo', orderNo)
    .eq('NeedsConfirmation', true)
    .order('SubmittedAtUtc', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data as { Token: string; Latitude: number; Longitude: number; Address: string | null; Notes: string | null } | null;
}

async function upcomingStopDate(supabase: SupabaseClient, order: GmaOrderRow): Promise<string | null> {
  const ids = [order.OrderNo, order.PancakeReceiptNo].filter(Boolean) as string[];
  const [{ data: byAo }, { data: byOnline }] = await Promise.all([
    supabase.from('DeliveryStops').select('DeliveryDate').eq('AutomatedOrderNo', order.OrderNo).gte('DeliveryDate', manilaToday()).order('DeliveryDate').limit(1),
    order.PancakeReceiptNo
      ? supabase.from('DeliveryStops').select('DeliveryDate').in('OrderID', ids).gte('DeliveryDate', manilaToday()).order('DeliveryDate').limit(1)
      : Promise.resolve({ data: [] })
  ]);
  return (byAo?.[0]?.DeliveryDate ?? byOnline?.[0]?.DeliveryDate ?? null) as string | null;
}

// Logs a photo the bot sent (send_item_image, the review guide) as its own ChatbotMessages row, so
// GMA Conversations shows it in the thread - our own app's Messenger echoes are ignored by the
// webhook, so without this the photo was sent to the customer but never appeared in the inbox.
export async function logBotImage(supabase: SupabaseClient, psid: string, imageUrl: string): Promise<void> {
  const { error } = await supabase.from('ChatbotMessages').insert({
    Psid: psid, Role: 'assistant', Content: '[Photo]', AttachmentUrl: imageUrl, AttachmentType: 'image', DeliveryStatus: 'Sent'
  });
  if (error) console.error('Could not log bot photo:', error.message);
}

export interface ExecuteToolParams {
  supabase: SupabaseClient;
  psid: string;
  // The Facebook Page this conversation belongs to - only actually used by create_order (stored on
  // AutomatedOrders.GmaPageId, the same column staff-created GMA Conversations orders use). Every
  // other tool only ever needs psid. Optional/blank in the sandbox (docs/ai-bot-sandbox.html),
  // where create_order is always simulated anyway - see chatbot-sandbox-reply/index.ts.
  pageId?: string;
  name: string;
  input: Record<string, unknown>;
  followUpSettings: Record<string, unknown> | null;
  // Only create_order's location fallback reads this (aiSettings.DefaultLocation) - see
  // buildSystemPrompt's DEFAULT BRANCH line, which is the primary way Claude learns this same value.
  aiSettings?: Record<string, unknown> | null;
  // When true (docs/ai-bot-sandbox.html testing), every side-effecting case below skips its real
  // action and returns a "SANDBOX MODE" description instead - see this file's header comment.
  simulate?: boolean;
  pageAccessToken?: string;
  graphVersion?: string;
}

type BotOrderItemInput = { item_code?: string; quantity?: number; variant?: string; custom_price?: number; notes?: string; extra_to_set?: boolean };
type BotOrderLine = { CategoryCode: string | null; ItemCode: string | null; ItemName: string; Quantity: number; Price: number; Notes: string | null; VariationId?: string | null };

// Glass thickness (mm) named in an aquarium's name/description/notes - "3MM GLASS", "10mm glass",
// "Glass thickness: 12mm" - or 0 if none is stated.
function glassMmFromText(text: string): number {
  const m = /(\d+(?:\.\d+)?)\s*mm\s*(?:tempered\s*|low[\s-]*iron\s*)?glass/i.exec(text)
    || /glass[^0-9\n]{0,20}(\d+(?:\.\d+)?)\s*mm/i.exec(text);
  return m ? Number(m[1]) : 0;
}

// Stand tubular size named in a stand's name/description/notes ("2x2", "1 1/2 x 1 1/2", "1.5x1.5",
// "1x1"), or null if none is stated. Only square pairs of 1 / 1.5 / 2 count, so a stand's own
// dimensions (e.g. "48x18") aren't mistaken for its tubular.
function standTubularFromText(text: string): string | null {
  const t = text.replace(/1\s+1\/2|1½/g, '1.5');
  const re = /(?<![\d.])(1\.5|1|2)\s*["']?\s*[x×]\s*(1\.5|1|2)(?![\d.])/gi;
  for (const m of t.matchAll(re)) {
    if (m[1] === m[2]) return m[1] === '1.5' ? '1.5x1.5' : `${m[1]}x${m[1]}`;
  }
  return null;
}

// 10mm+ glass always needs a 2x2 stand frame (enforceStandTubularSafety). compute_aquarium_quote
// already forces that for a stand quoted with the tank, but a ready-made STAND item (or a
// CUSTOM-STAND line quoted separately) added next to a 10mm+ tank was never checked, so a 75g
// 10mm custom tank could go out with a 1.5x1.5 catalog stand. Returns an error string, or null.
function checkStandTubularForGlass(
  items: BotOrderItemInput[],
  catalogByCode: Map<string, { Code: string; Name: string; Description?: string | null; CategoryCode: string | null }>
): string | null {
  const cat = (it: BotOrderItemInput) => String(catalogByCode.get(String(it.item_code ?? '').trim())?.CategoryCode ?? '').trim().toUpperCase();
  const tag = (it: BotOrderItemInput) => String(it.item_code ?? '').trim().toUpperCase();
  const catalogText = (it: BotOrderItemInput) => {
    const c = catalogByCode.get(String(it.item_code ?? '').trim());
    return c ? `${c.Name} ${c.Description ?? ''}` : '';
  };

  let maxGlassMm = 0;
  for (const it of items) {
    if (tag(it) === 'CUSTOM-AQUARIUM') maxGlassMm = Math.max(maxGlassMm, glassMmFromText(String(it.notes ?? '')));
    else if (cat(it) === 'AQUARIUM') maxGlassMm = Math.max(maxGlassMm, glassMmFromText(catalogText(it)));
  }
  if (maxGlassMm < 10) return null;

  for (const it of items) {
    const isCatalogStand = cat(it) === 'STAND';
    if (!isCatalogStand && tag(it) !== 'CUSTOM-STAND') continue;
    const name = isCatalogStand ? (catalogByCode.get(String(it.item_code).trim())?.Name ?? String(it.item_code)) : 'The custom stand';
    const tubular = standTubularFromText(isCatalogStand ? catalogText(it) : String(it.notes ?? ''));
    if (tubular === '2x2') continue;
    if (!isCatalogStand && tubular === null) continue; // custom stand notes without a size - quoted via compute_aquarium_quote, which already forces 2x2
    return `Cannot save the order - the aquarium on this order uses ${maxGlassMm}mm glass, and 10mm+ glass always needs a 2x2 tubular stand frame (safety rule). ${name}${isCatalogStand ? ` (${it.item_code})` : ''} is ${tubular ? `${tubular} tubular` : 'not listed as 2x2 tubular'}. Remove that stand and offer a ready-made stand that is 2x2, or quote a custom 2x2 stand with compute_aquarium_quote (add_stand, stand_tubular "2x2") and add it as CUSTOM-STAND. Explain to the customer that this protects the tank from cracking and the stand from collapsing under the heavier glass.`;
  }
  return null;
}

// The order lines for create_order / modify_order, priced and variant-checked server-side. Returns an
// error string (relayed to the model) when an item can't be ordered as given.
// wholesale = true prices each eligible line (category IsWholesaleApplicable + a WholesalePrice set -
// same gate as public_search_items) at its wholesale price, and refuses when those lines come to less
// than WHOLESALE_MIN_TOTAL. Everything else on the order (no wholesale price, Sets, CUSTOM-*) stays retail.
// Exported for chatbot-sandbox-reply's tool_test mode (docs/system-tests.html wholesale checks) - it
// only reads Items/Categories/Variants, so it's safe to run on its own.
export async function buildBotOrderLines(
  supabase: SupabaseClient,
  items: BotOrderItemInput[],
  opts: { wholesale?: boolean } = {}
): Promise<{ orderLines: BotOrderLine[]; estimatedTotal: number; wholesaleTotal: number; wholesaleLineCount: number } | string> {
  // Item name/price are ALWAYS looked up from the real catalog here, never trusted from the
  // model - an AI-guessed item_code or price is exactly the kind of input that needs
  // independent server-side verification, same discipline as every other order-creation path
  // in this codebase (see sql/supabase_submit_automated_order_price_validation.sql's header).
  //
  // EXCEPT a custom-built aquarium/stand ("CUSTOM-AQUARIUM"/"CUSTOM-STAND"), which has no real
  // catalog price to verify against - its price comes from the customer-confirmed
  // compute_aquarium_quote result already relayed in this conversation (custom_price), same
  // trust level that tool's own number already carries. This line is still tagged to a REAL
  // Items row (matching docs/js/orderNow.js's own customer-facing wizard convention - see
  // ItemCode: null / CategoryCode: 'CUSTOM-AQUARIUM' there and _push_automated_order_to_pancake's
  // Name-based fallback match), just with its price/spec supplied here instead of read from
  // that row's own (placeholder) RetailPrice/Price. CUSTOM-STICKER is the same idea for a
  // compute_sticker_quote line (orderNow.js's 'Custom Accessory/Sticker' convention).
  // CUSTOM-SUMP = a compute_sump_quote sump bought on its own (orderNow.js's 'Custom Filtration').
  const CUSTOM_ITEM_CODES = new Set(['CUSTOM-AQUARIUM', 'CUSTOM-STAND', 'CUSTOM-STICKER', 'CUSTOM-SUMP']);
  const CUSTOM_ITEM_NAMES: Record<string, string> = {
    'CUSTOM-AQUARIUM': 'Custom Aquarium',
    'CUSTOM-STAND': 'Custom Stand',
    'CUSTOM-SUMP': 'Custom Filtration',
    'CUSTOM-STICKER': 'Custom Accessory/Sticker'
  };
  const customItems = items.filter((it) => CUSTOM_ITEM_CODES.has(String(it.item_code ?? '').trim().toUpperCase()));
  const catalogCodedItems = items.filter((it) => !CUSTOM_ITEM_CODES.has(String(it.item_code ?? '').trim().toUpperCase()));

  for (const it of customItems) {
    const tag = String(it.item_code ?? '').trim().toUpperCase();
    if (!(Number(it.custom_price) > 0)) {
      return `Cannot save the order - ${tag} needs a custom_price greater than 0 (the price already confirmed via ${tag === 'CUSTOM-STICKER' ? 'compute_sticker_quote' : tag === 'CUSTOM-SUMP' ? 'compute_sump_quote' : 'compute_aquarium_quote'}).`;
    }
    if (!String(it.notes ?? '').trim()) {
      return `Cannot save the order - ${tag} needs a notes value with the full confirmed spec (${tag === 'CUSTOM-STICKER' ? 'type, size, thickness, etc.' : tag === 'CUSTOM-SUMP' ? 'sump type, dimensions, glass thickness, piping/overflow/filter media/pump/light' : 'dimensions, glass thickness, etc.'}).`;
    }
    // Plain/Tiles Sticker and Acrylic (not an Acrylic Sump Cover) need a color in the notes.
    const notes = String(it.notes ?? '');
    if (tag === 'CUSTOM-STICKER' && /\b(plain sticker|tiles? sticker|sticker tiles|acrylic)\b/i.test(notes)
        && !/sump cover/i.test(notes) && !/\bcolou?r:\s*(black|white|blue)\b/i.test(notes)) {
      return 'Cannot save the order - a Plain Sticker / Tiles Sticker / Acrylic line needs its color in notes as "Color: Black", "Color: White" or "Color: Blue". Ask the customer which color (only those three are offered), then try again.';
    }
  }

  const codes = [...new Set(catalogCodedItems.map((it) => String(it.item_code ?? '').trim()).filter(Boolean))];
  if (codes.length === 0 && customItems.length === 0) return 'Cannot save the order - no valid item_code values were given.';

  type CatalogItem = { Code: string; Name: string; Description: string | null; RetailPrice: number | null; Price: number | null; CategoryCode: string | null; WholesalePrice: number | null };
  const catalogByCode = new Map<string, CatalogItem>();
  // Item code -> wholesale price, only for wholesale-eligible items (filled when opts.wholesale).
  const wholesalePriceByCode = new Map<string, number>();

  if (codes.length > 0) {
    const { data: catalogItems, error: itemsError } = await supabase
      .from('Items')
      .select('Code, Name, Description, RetailPrice, Price, CategoryCode, WholesalePrice')
      .in('Code', codes)
      .eq('IsActive', true);
    if (itemsError) return `Could not validate items: ${itemsError.message}`;
    for (const it of (catalogItems ?? []) as CatalogItem[]) catalogByCode.set(it.Code, it);
    const unknownCodes = codes.filter((c) => !catalogByCode.has(c));
    if (unknownCodes.length > 0) {
      return `These item_code value(s) don't match a real, active catalog item: ${unknownCodes.join(', ')}. Use search_items or list_items_in_category to find the correct code - never invent one.`;
    }

    // A set already contains its parts (AO-00121: SET-019 has the AST-005 Dual Stand, and Vic punched
    // AST-005 again as its own line to carry the Black Paint choice). Refuse a separate line for a part
    // the set already has, unless the customer asked for an extra one. Skipped if the lookup isn't
    // installed yet (sql/supabase_chatbot_set_parts_and_tool_log.sql).
    const setCodes = [...catalogByCode.values()].filter((c) => String(c.CategoryCode ?? '').trim().toUpperCase() === 'SET').map((c) => c.Code);
    if (setCodes.length > 0) {
      const { data: partRows, error: partsError } = await supabase.rpc('bot_set_part_codes', { p_set_codes: setCodes });
      if (partsError) {
        console.error('bot_set_part_codes failed:', partsError.message);
      } else {
        const parts = (partRows ?? []) as Array<{ set_code: string; item_code: string; item_name: string }>;
        for (const it of catalogCodedItems) {
          const code = String(it.item_code ?? '').trim();
          const part = parts.find((p) => p.item_code === code && p.set_code !== code);
          if (part && it.extra_to_set !== true) {
            const setName = catalogByCode.get(part.set_code)?.Name ?? part.set_code;
            return `Cannot save the order - ${part.item_name} (${code}) is already part of ${setName} (${part.set_code}); the set comes with it at the set price. Remove that line. If the customer chose an option for it (e.g. Black Paint for the stand, Black Sealant for the tank), put it in the SET line's notes instead (e.g. "Stand: Black Paint"). Only if the customer clearly asked for an EXTRA one on top of the set's own, keep the line and pass extra_to_set: true.`;
          }
        }
      }
    }

    if (opts.wholesale) {
      const categoryCodes = [...new Set([...catalogByCode.values()].map((c) => String(c.CategoryCode ?? '').trim()).filter(Boolean))];
      const { data: categoryRows, error: categoriesError } = categoryCodes.length
        ? await supabase.from('Categories').select('Code, IsWholesaleApplicable').in('Code', categoryCodes)
        : { data: [], error: null };
      if (categoriesError) return `Could not check wholesale pricing: ${categoriesError.message}`;
      const eligibleCategories = new Set(
        ((categoryRows ?? []) as Array<{ Code: string; IsWholesaleApplicable: boolean | null }>)
          .filter((c) => c.IsWholesaleApplicable === true)
          .map((c) => String(c.Code).trim())
      );
      for (const c of catalogByCode.values()) {
        const wp = Number(c.WholesalePrice);
        if (eligibleCategories.has(String(c.CategoryCode ?? '').trim()) && wp > 0) wholesalePriceByCode.set(c.Code, wp);
      }
    }
  }

  const standTubularError = checkStandTubularForGlass(items, catalogByCode);
  if (standTubularError) return standTubularError;

  // Resolve each catalog line's variant (color/option) to a real Variants."VariationId", stored
  // on AutomatedOrderLines."VariationId" so _push_automated_order_to_pancake tags that exact
  // variation. Without it the push falls back to Items."VariationId" - one representative
  // variation per product - which is how AO-00029 (Black Sealant requested, only in the line
  // note) went to Pancake as Clear Sealant. A product with 2+ variants is refused until the
  // option is given, rather than silently defaulting.
  const variationIdByItem = new Map<object, string>();
  if (codes.length > 0) {
    const { data: variantRows, error: variantsError } = await supabase
      .from('Variants')
      .select('VariationId, MainItemCode, SKU')
      .in('MainItemCode', codes);
    if (variantsError) return `Could not validate item variants: ${variantsError.message}`;

    const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    // "AQ-024-BlackSealant" -> "Black Sealant" (same derivation as stock_by_variant's option -
    // see sql/supabase_chatbot_stock_variant_option.sql).
    const optionLabel = (sku: string | null, code: string, variationId: string) => {
      if (!sku) return variationId;
      const rest = sku.toUpperCase().startsWith(code.toUpperCase() + '-') ? sku.slice(code.length + 1) : sku;
      return rest.replace(/([a-z])([A-Z])/g, '$1 $2').trim() || sku;
    };

    for (const it of catalogCodedItems) {
      const code = String(it.item_code ?? '').trim();
      const variants = ((variantRows ?? []) as Array<{ VariationId: string; MainItemCode: string; SKU: string | null }>)
        .filter((v) => v.MainItemCode === code)
        .map((v) => ({ id: v.VariationId, sku: v.SKU ?? '', option: optionLabel(v.SKU, code, v.VariationId) }));
      if (variants.length === 0) continue;
      if (variants.length === 1) {
        variationIdByItem.set(it, variants[0].id);
        continue;
      }

      const itemName = catalogByCode.get(code)?.Name ?? code;
      const optionList = variants.map((v) => `${v.option} (${v.sku || v.id})`).join(', ');
      const wanted = normalize(String(it.variant ?? ''));
      if (!wanted) {
        return `Cannot save the order - ${itemName} (${code}) comes in more than one option: ${optionList}. Confirm with the customer which one they want, then pass it as that item's variant.`;
      }
      const exact = variants.filter((v) => normalize(v.sku) === wanted || normalize(v.option) === wanted);
      const matches = exact.length > 0 ? exact : variants.filter((v) => normalize(v.option).includes(wanted));
      if (matches.length !== 1) {
        return `Cannot save the order - "${it.variant}" doesn't match exactly one option of ${itemName} (${code}). Its options are: ${optionList}. Pass one of these as the variant.`;
      }
      variationIdByItem.set(it, matches[0].id);
    }
  }

  // No check here that the CUSTOM-* placeholder Items rows exist: the bot no longer pushes to
  // Pancake (see the insert below), so a missing row only matters when staff push the order -
  // and the push already refuses and shows the error then (PancakeSyncStatus 'Failed').

  let estimatedTotal = 0;
  let wholesaleTotal = 0;
  let wholesaleLineCount = 0;
  const orderLines = items.map((it) => {
    const tag = String(it.item_code ?? '').trim().toUpperCase();
    const quantity = Math.max(1, Math.trunc(Number(it.quantity) || 1));

    if (CUSTOM_ITEM_CODES.has(tag)) {
      const price = Number(it.custom_price) || 0;
      estimatedTotal += quantity * price;
      return {
        CategoryCode: tag,
        ItemCode: null,
        ItemName: CUSTOM_ITEM_NAMES[tag],
        Quantity: quantity,
        Price: price,
        Notes: String(it.notes ?? '').trim() || null
      };
    }

    const catalogItem = catalogByCode.get(String(it.item_code ?? '').trim())!;
    const wholesalePrice = wholesalePriceByCode.get(catalogItem.Code);
    const price = wholesalePrice ?? Number(catalogItem.RetailPrice ?? catalogItem.Price ?? 0);
    if (wholesalePrice != null) {
      wholesaleTotal += quantity * wholesalePrice;
      wholesaleLineCount++;
    }
    estimatedTotal += quantity * price;
    return {
      CategoryCode: catalogItem.CategoryCode,
      ItemCode: catalogItem.Code,
      ItemName: catalogItem.Name,
      Quantity: quantity,
      Price: price,
      Notes: String(it.notes ?? '').trim() || null,
      VariationId: variationIdByItem.get(it) ?? null
    };
  });

  if (opts.wholesale) {
    if (wholesaleLineCount === 0) {
      return 'Cannot save the order at wholesale - none of these items has a wholesale price (only individual Aquarium / Stand / Sump Filtration items with one set qualify; Sets and custom builds never do). Tell the customer this order is at regular retail pricing, and place it with pricing "retail" once they agree.';
    }
    if (wholesaleTotal < WHOLESALE_MIN_TOTAL) {
      const short = WHOLESALE_MIN_TOTAL - wholesaleTotal;
      return `Cannot save the order at wholesale - the wholesale-priced items come to PHP ${wholesaleTotal.toFixed(2)}, below the PHP ${WHOLESALE_MIN_TOTAL.toFixed(2)} wholesale minimum (short by PHP ${short.toFixed(2)}). Tell the customer how much short they are and let them choose: add more wholesale-eligible items to reach the minimum, or go with regular retail pricing (pricing "retail"). Never place it at wholesale below the minimum.`;
    }
  }

  return { orderLines, estimatedTotal, wholesaleTotal, wholesaleLineCount };
}

export async function executeTool(params: ExecuteToolParams): Promise<string> {
  const { supabase, psid, pageId, name, input, followUpSettings, aiSettings, simulate = false, pageAccessToken, graphVersion } = params;
  switch (name) {
    case 'search_items': {
      const query = String(input.query ?? '').trim();
      if (!query) return 'No search query provided.';
      const { data, error } = await supabase.rpc('public_search_items', { p_query: query });
      if (error) return `Search failed: ${error.message}`;
      return data && data.length > 0 ? JSON.stringify(data) : 'No matching products found.';
    }
    case 'list_categories': {
      const { data, error } = await supabase.rpc('public_list_order_categories');
      if (error) return `Lookup failed: ${error.message}`;
      return JSON.stringify(data ?? []);
    }
    case 'list_wholesale_prices': {
      const { data, error } = await supabase.rpc('public_list_wholesale_items');
      if (error) return `Lookup failed: ${error.message}`;
      return data && data.length > 0 ? JSON.stringify(data) : 'No wholesale prices are currently set on any item.';
    }
    case 'list_aquarium_sets': {
      const { data, error } = await supabase.rpc('public_list_aquarium_sets');
      if (error) return `Lookup failed: ${error.message}`;
      // A set with no price yet (e.g. AS-014 at 0) must never be quoted as free - leave it out.
      const sets = ((data ?? []) as Array<Record<string, unknown>>).filter((row) => Number(row.price) > 0);
      return sets.length > 0 ? JSON.stringify(sets) : 'No ready-made aquarium sets are currently available.';
    }
    case 'list_new_arrivals': {
      // sql/supabase_new_arrivals.sql - same list as the website's New Arrivals section.
      const { data, error } = await supabase.rpc('public_get_new_arrivals', { p_days: null });
      if (error) return `Lookup failed: ${error.message}`;
      const rows = ((data ?? []) as Array<Record<string, unknown>>)
        .map((r) => ({ item_code: r.code, name: r.name, category: r.category_code, branch: r.branch, arrived_on: r.arrived_on }));
      return rows.length > 0 ? JSON.stringify(rows) : 'No new fish or plants have arrived at either branch in the last few days.';
    }
    case 'list_items_in_category': {
      const categoryCode = String(input.category_code ?? '').trim();
      if (!categoryCode) return 'No category code provided.';
      const { data, error } = await supabase.rpc('public_list_order_items', { p_category_code: categoryCode });
      if (error) return `Lookup failed: ${error.message}`;
      return data && data.length > 0 ? JSON.stringify(data) : 'No active items found in that category.';
    }
    case 'get_order_status': {
      const orderNo = String(input.order_no ?? '').trim();
      if (!orderNo) return 'No order number provided.';

      const { data: automatedData, error: automatedError } = await supabase.rpc('public_get_automated_order_status', {
        p_order_no: orderNo
      });
      if (automatedError) return `Lookup failed: ${automatedError.message}`;
      if (automatedData && automatedData.length > 0) {
        if (!(await orderBelongsToChat(supabase, psid, [orderNo], simulate))) return ORDER_NOT_VERIFIED_RESULT;
        // Portal-rendered receipt, NOT Pancake's own order link - per direct decision, the bot
        // never shares Pancake's link with customers (see supabase_automated_order_portal_receipt.sql).
        const receiptUrl = `https://rspetstop.com/online-order-receipt.html?order=${encodeURIComponent(orderNo)}`;
        // Item list too, so the bot can check "what I received isn't on the receipt" complaints
        // line by line (HANDLING COMPLAINTS) - same name/quantity shape as the Online Order items.
        const { data: aoLines } = await supabase.from('AutomatedOrderLines')
          .select('ItemName, Quantity').eq('OrderNo', orderNo).order('EntryNo');
        const items = (aoLines ?? []).map((l: Record<string, unknown>) => ({ item_name: l.ItemName, quantity: l.Quantity }));
        const [acceptance, payment, statusUrl] = await Promise.all([
          getOrderAcceptance(supabase, [orderNo]), getOrderPayment(supabase, orderNo), getOrderStatusUrl(supabase, orderNo)
        ]);
        return JSON.stringify({ orderType: 'Automated Order', ...automatedData[0], items, acceptance, payment, receiptUrl, ...(statusUrl ? { statusUrl } : {}) });
      }

      // Not an Automated Order - try it as a regular Pancake Online Order instead (see
      // supabase_chatbot_online_order_status_rpc.sql). Most customers' order numbers are this kind,
      // not an AO-xxxxx one, so both are always checked rather than requiring the customer to know
      // which system their order lives in.
      const { data: onlineData, error: onlineError } = await supabase.rpc('public_get_online_order_status', {
        p_order_id: orderNo
      });
      if (onlineError) return `Lookup failed: ${onlineError.message}`;
      if (onlineData && onlineData.length > 0) {
        // Walk-ins are found by POS receipt no. too (supabase_chatbot_walkin_order_status.sql), so
        // everything below uses the resolved OrderID, not what the customer typed.
        const order = onlineData[0];
        const orderId = String(order.order_id);
        const isWalkIn = order.order_type === 'Walk-in Order';
        if (!(await orderBelongsToChat(supabase, psid, [orderNo, orderId], simulate))) {
          // Counter sales are often saved with a placeholder contact ("POS WALKIN ORDERS" / 11111 - e.g.
          // 118359), so no mobile number can ever match - hand it to staff instead of looping on numbers.
          if (isWalkIn) {
            const { data: w } = await supabase.from('OnlineOrders').select('WalkinCustomerPhone').eq('OrderID', orderId).maybeSingle();
            if (!phoneKey(w?.WalkinCustomerPhone)) return WALKIN_NO_CONTACT_RESULT;
          }
          return ORDER_NOT_VERIFIED_RESULT;
        }
        const { data: lineData, error: lineError } = await supabase.rpc('public_get_online_order_lines', { p_order_id: orderId });
        if (lineError) return `Lookup failed: ${lineError.message}`;
        // No image/PDF rendering exists in this stack (see supabase_chatbot_online_order_receipt.sql
        // header) - the bot shares a link to a public, no-login receipt page instead, only when the
        // customer actually asks for a receipt/proof of order, not on every status check. The receipt
        // page doesn't cover walk-ins (they got the POS receipt at the counter), so none for them.
        const receiptUrl = isWalkIn ? undefined : `https://rspetstop.com/online-order-receipt.html?order=${encodeURIComponent(orderId)}`;
        // Per-part build progress (tank / stand maker done or not) - no staff names, see
        // supabase_chatbot_order_production_progress.sql. Internal Portal Chat only also gets the
        // maker's name (supabase_chatbot_order_production_maker_names.sql, service_role only) -
        // never Messenger/website/sandbox. Best-effort: a failure here never hides the status.
        const productionRpc = psid.startsWith('portal-chat:') ? 'staff_get_online_order_production' : 'public_get_online_order_production';
        const [{ data: productionData }, acceptance, payment, statusUrl] = await Promise.all([
          supabase.rpc(productionRpc, { p_order_id: orderId }),
          getOrderAcceptance(supabase, [orderNo, orderId]),
          isWalkIn ? Promise.resolve(null) : getOrderPayment(supabase, orderId),
          getOrderStatusUrl(supabase, orderId)
        ]);
        return JSON.stringify({
          orderType: order.order_type ?? 'Online Order',
          ...order,
          items: lineData ?? [],
          production: productionData ?? [],
          acceptance,
          ...(payment ? { payment } : {}),
          ...(receiptUrl ? { receiptUrl } : {}),
          ...(statusUrl ? { statusUrl } : {})
        });
      }

      return 'No order found with that number.';
    }
    case 'escalate_to_staff': {
      const reason = String(input.reason ?? 'Customer requested human assistance.');
      if (simulate) {
        return `SANDBOX MODE - no real escalation was sent. If this were live, staff would be notified via Telegram: "${reason}"`;
      }
      await supabase
        .from('ChatbotConversations')
        .update({ Status: 'Escalated', EscalatedAtUtc: new Date().toISOString(), EscalationCheckinSentAtUtc: null })
        .eq('Psid', psid);
      await supabase.rpc('_telegram_send_message', { p_text: `Chatbot escalation (PSID ${psid}): ${reason}` });
      return 'Staff have been notified and will follow up with the customer directly in this conversation.';
    }
    case 'log_capability_gap': {
      const question = String(input.question ?? '').trim();
      if (!question) return 'No question provided to log.';
      // Not gated behind `simulate` - this is a meta/product-improvement record about a gap in
      // Alice herself, not a customer-facing side effect, so it's useful to capture even from the
      // AI Bot Sandbox or a portal chat test, not just live channels.
      const channel = psid.startsWith('web:') ? 'website'
        : psid.startsWith('sandbox:') ? 'sandbox'
        : psid.startsWith('portal-chat:') ? 'portal-chat'
        : psid.startsWith('telegram:') ? 'telegram'
        : 'messenger';
      await supabase.from('BotCapabilityGaps').insert({ Channel: channel, Question: question });
      return 'Logged for the team to review as a possible future feature. Make sure the person already knows honestly that you can\'t help with this yet.';
    }
    case 'send_item_image': {
      const itemCode = String(input.item_code ?? '').trim();
      if (!itemCode) return 'No item code provided.';

      const { data: imagesRaw, error } = await supabase.rpc('public_get_item_image', { p_code: itemCode });
      if (error) return `Lookup failed: ${error.message}`;

      const imageUrl = imagesRaw ? String(imagesRaw).split(',')[0].trim() : '';
      if (!imageUrl) return 'No photo is on file for that item - let the customer know a photo isn\'t available yet.';

      if (simulate) {
        return `SANDBOX MODE - no real photo was sent. If this were live, this photo would be sent to the customer: ${imageUrl}`;
      }

      if (!pageAccessToken) return 'Photo sending is not configured right now.';
      const sent = await sendMessengerImage(psid, imageUrl, pageAccessToken, graphVersion || DEFAULT_GRAPH_VERSION);
      if (sent) await logBotImage(supabase, psid, imageUrl);
      return sent ? 'Photo sent to the customer.' : 'Sending the photo failed - let the customer know and continue without it.';
    }
    case 'send_sticker_color_sample': {
      const color = STICKER_COLORS.find((c) => c.toLowerCase() === String(input.color ?? '').trim().toLowerCase());
      if (!color) return `Unknown color - only ${STICKER_COLORS.join(', ')} are offered.`;
      const imageUrls = STICKER_COLOR_SAMPLE_IMAGES[color];

      if (simulate) {
        return `SANDBOX MODE - no real photos were sent. If this were live, these ${color} sticker samples would be sent: ${imageUrls.join(', ')}`;
      }

      if (!pageAccessToken) return 'Photo sending is not configured right now - describe the color in words instead.';
      let sentCount = 0;
      for (const imageUrl of imageUrls) {
        if (await sendMessengerImage(psid, imageUrl, pageAccessToken, graphVersion || DEFAULT_GRAPH_VERSION)) {
          await logBotImage(supabase, psid, imageUrl);
          sentCount++;
        }
      }
      return sentCount > 0
        ? `${sentCount} ${color} sticker sample photo(s) sent to the customer.`
        : 'Sending the sample photos failed - let the customer know and continue without them.';
    }
    case 'send_promo_image': {
      // Only URLs the owner typed into AI Bot Setup > Custom Directions can be sent - the model can't
      // send an arbitrary link it made up or a customer gave it.
      const imageUrl = String(input.image_url ?? '').trim();
      const directions = String(aiSettings?.CustomDirections ?? '');
      if (!/^https:\/\/\S+$/i.test(imageUrl) || !directions.includes(imageUrl)) {
        return 'That image URL is not one of the store owner\'s promo images - do not send it. Describe the promo in words instead.';
      }
      if (simulate) {
        return `SANDBOX MODE - no real photo was sent. If this were live, this promo image would be sent: ${imageUrl}`;
      }
      if (!pageAccessToken) return `Photo sending isn't available in this chat - paste this link in your reply so they can open the flyer: ${imageUrl}`;
      const sent = await sendMessengerImage(psid, imageUrl, pageAccessToken, graphVersion || DEFAULT_GRAPH_VERSION);
      if (sent) await logBotImage(supabase, psid, imageUrl);
      return sent ? 'Promo image sent to the customer.' : `Sending the image failed - paste this link instead: ${imageUrl}`;
    }
    case 'react_to_message': {
      const reactionName = String(input.reaction ?? '').trim();
      const emoji = REACTION_EMOJI[reactionName];
      if (!emoji) return 'Unknown reaction - use love, smile or sad.';
      if (simulate) return `SANDBOX MODE - no real reaction was sent. If this were live, the customer's latest message would get a ${emoji} reaction.`;
      // Messenger only - the website widget, Portal Chat and Telegram have no reactions.
      if (psid.includes(':')) return 'Reactions aren\'t available on this channel - carry on without one.';
      if (!pageAccessToken) return 'Reactions are not configured right now - carry on without one.';

      // The customer's latest Messenger message (extra photos are "<mid>#2"; Page comments are "comment:...").
      const { data: row } = await supabase
        .from('ChatbotMessages')
        .select('Id, FacebookMessageId')
        .eq('Psid', psid)
        .eq('Role', 'user')
        .not('FacebookMessageId', 'is', null)
        .not('FacebookMessageId', 'like', 'comment:%')
        .order('Id', { ascending: false })
        .limit(1)
        .maybeSingle();
      const mid = String(row?.FacebookMessageId ?? '').split('#')[0];
      if (!row || !mid) return 'There is no customer message to react to - carry on without one.';

      const sent = await sendMessengerReaction(psid, mid, emoji, pageAccessToken, graphVersion || DEFAULT_GRAPH_VERSION);
      console.log('Bot reaction', JSON.stringify({ psid, emoji, messageId: row.Id, sent }));
      if (!sent) return 'The reaction could not be sent - carry on without it, don\'t mention it.';
      // Shown on the message in GMA Conversations, same as a staff reaction.
      await supabase.from('ChatbotMessages').update({ StaffReaction: emoji }).eq('Id', row.Id);
      return `Reacted ${emoji} to the customer's message. Still send your normal text reply.`;
    }
    case 'create_location_pin_link': {
      // Same one-time link as GMA Conversations' 📍 button (sql/supabase_gma_location_pin.sql, docs/pin-location.html).
      if (simulate) {
        return 'SANDBOX MODE - no real link was created. If this were live, the customer would get a link like: https://rspetstop.com/pin-location.html?t=<one-time-code>';
      }
      const { data: row, error } = await supabase
        .from('ChatbotLocationRequests')
        .insert({ Psid: psid, RequestedBy: botStaffName(psid) })
        .select('Token')
        .single();
      if (error || !row?.Token) {
        console.error('create_location_pin_link failed:', error?.message);
        return 'The map link could not be created right now - ask the customer to type their full address (house no., street, barangay, city) and a landmark instead.';
      }
      return JSON.stringify({ link: `https://rspetstop.com/pin-location.html?t=${row.Token}` });
    }
    case 'compute_aquarium_quote':
      return JSON.stringify(await computeAquariumQuote(supabase, input));
    case 'compute_sump_quote':
      return JSON.stringify(await computeSumpQuote(supabase, input));
    case 'compute_delivery_quote':
      return JSON.stringify(await computeDeliveryQuote(supabase, input));
    case 'compute_lalamove_quote':
      return JSON.stringify(await computeLalamoveQuote(supabase, input));
    case 'compute_sticker_quote':
      return JSON.stringify(await computeStickerQuote(supabase, input));
    case 'compute_repair_quote':
      return JSON.stringify(await computeRepairQuote(supabase, input));
    case 'get_driver_location':
      return JSON.stringify(await computeDriverLocation(supabase, input));
    case 'save_customer_info': {
      const name = String(input.name ?? '').trim();
      const phone = String(input.phone ?? '').trim();
      const address = String(input.address ?? '').trim();
      if (!name && !phone && !address) return 'Nothing to save - name, phone, and address were all empty.';

      if (simulate) {
        return `SANDBOX MODE - no real record was saved. If this were live, this would be saved to the customer record: ${JSON.stringify({ name: name || undefined, phone: phone || undefined, address: address || undefined })}`;
      }

      const update: Record<string, unknown> = {};
      if (name) {
        update.CustomerName = name;
        update.CustomerNameSource = 'CustomerProvided';
      }
      if (phone) update.CustomerPhone = phone;
      if (address) update.CustomerAddress = address;

      const { error } = await supabase.from('ChatbotConversations').update(update).eq('Psid', psid);
      if (error) return `Could not save that: ${error.message}`;
      return 'Saved to the customer record.';
    }
    case 'create_order': {
      const customerName = String(input.customer_name ?? '').trim();
      const customerPhoneRaw = String(input.customer_phone ?? '').trim();
      const customerEmail = String(input.customer_email ?? '').trim();
      const fulfillmentType = String(input.fulfillment_type ?? '').trim();
      const deliveryAddress = String(input.delivery_address ?? '').trim();
      const location = String(input.location ?? '').trim() || String(aiSettings?.DefaultLocation ?? '').trim() || 'GMA';
      const notes = String(input.notes ?? '').trim();
      const items = Array.isArray(input.items)
        ? (input.items as Array<{ item_code?: string; quantity?: number; variant?: string; custom_price?: number; notes?: string }>)
        : [];

      if (!customerName) return 'Cannot place the order - customer_name is required. Ask the customer for it.';
      const phoneDigits = customerPhoneRaw.replace(/[^0-9]/g, '');
      if (!/^(09\d{9}|639\d{9})$/.test(phoneDigits)) {
        return 'Cannot place the order - customer_phone must be a valid PH mobile number (e.g. 09171234567). Ask the customer for it again.';
      }
      if (fulfillmentType !== 'Pickup' && fulfillmentType !== 'Delivery') {
        return 'Cannot place the order - fulfillment_type must be Pickup or Delivery.';
      }
      if (fulfillmentType === 'Delivery' && !deliveryAddress) {
        return 'Cannot place the order - a delivery_address is required when fulfillment_type is Delivery.';
      }
      if (items.length === 0) return 'Cannot place the order - at least one item is required.';

      // Cash on delivery (sql/supabase_automated_order_cod.sql): saved unpaid, no pay link, so it is never
      // auto-cancelled for not paying; staff can confirm it with no payment.
      const cashOnDelivery = input.cash_on_delivery === true;
      const payOnline = input.pay_online === true && !cashOnDelivery;
      if (simulate) {
        return `SANDBOX MODE - no real order was created. If this were live, an order for ${customerName} with ${items.length} item(s) would be saved ${cashOnDelivery ? 'as cash on delivery (unpaid, no pay link) for staff to review and confirm' : payOnline ? 'unpaid and the result would include its payLink, downPayment and requiresStaffReview' : 'for staff to review and confirm'}.`;
      }
      if (!pageId) return 'Cannot place the order right now - missing conversation context. Let the customer know staff will place it manually.';
      if (payOnline) {
        const { data: onlineOpen, error: onlineError } = await supabase.rpc('_xendit_online_payment_open');
        if (onlineError || !onlineOpen) return 'Cannot place the order - online payment is not available right now, and no order was saved. Use the usual payment methods in STORE INFO, and don\'t mention online payment again.';
      }

      // A prior order already existing for this conversation is deliberately NOT blocked here - a
      // real customer legitimately can come back to buy something else in the same Messenger
      // thread. Per direct instruction, deciding whether a new payment belongs to an existing order
      // or a genuinely new one is handled by ASKING the customer (the payment-clarification flow in
      // facebook-messenger-webhook/index.ts, which only calls this tool for a "new" order AFTER
      // that's been explicitly confirmed) rather than a hard refusal here. The PLACING ORDERS system
      // prompt rules carry the same "ask, don't assume" responsibility for the general conversation
      // path (when this tool is reached without going through a payment screenshot).

      const wholesale = String(input.pricing ?? '').trim().toLowerCase() === 'wholesale';
      const built = await buildBotOrderLines(supabase, items, { wholesale });
      if (typeof built === 'string') return built;
      const { orderLines, estimatedTotal, wholesaleTotal } = built;
      if (cashOnDelivery && orderLines.some((l) => l.ItemCode === null)) {
        return 'Cannot place the order as cash on delivery - custom builds need at least a 50% down payment first, and no order was saved. Explain that kindly, and offer the usual way to pay.';
      }

      const { data: orderNoData, error: orderNoError } = await supabase.rpc('_next_no_series_number', {
        p_series_code: 'AUTOMATED-ORDER',
        p_scope_key: ''
      });
      if (orderNoError || !orderNoData) return `Could not place the order: ${orderNoError?.message || 'no order number was issued'}.`;
      const orderNo = String(orderNoData);

      const { error: insertOrderError } = await supabase.from('AutomatedOrders').insert({
        OrderNo: orderNo,
        CustomerName: customerName,
        CustomerPhone: customerPhoneRaw,
        CustomerEmail: customerEmail || null,
        FulfillmentType: fulfillmentType,
        DeliveryAddress: fulfillmentType === 'Delivery' ? deliveryAddress : null,
        Notes: [wholesale ? `[WHOLESALE pricing - wholesale items PHP ${wholesaleTotal.toFixed(2)}, min PHP ${WHOLESALE_MIN_TOTAL}]` : '', notes]
          .filter(Boolean).join('\n') || null,
        IsWholesale: wholesale,
        IsCOD: cashOnDelivery,
        CodSetBy: cashOnDelivery ? botStaffName(psid) : null,
        CodSetAtUtc: cashOnDelivery ? new Date().toISOString() : null,
        Status: 'New',
        EstimatedTotal: estimatedTotal,
        Location: location,
        GmaPsid: psid,
        GmaPageId: pageId,
        UpdatedBy: botStaffName(psid),
        // Bot orders never go to Pancake - staff review it and click "Confirm Order", which creates
        // the Online Orders entry directly (admin_confirm_bot_order, sql/supabase_bot_orders_portal_confirm.sql).
        // Not 'Pending': cron_process_pending_automated_orders pushes every Pending row to Pancake.
        PancakeSyncStatus: 'Not Pushed',
        // Reminder and auto-cancel if it stays unpaid (sql/supabase_xendit_bot_pay_online.sql).
        AwaitingOnlinePaymentSinceUtc: payOnline ? new Date().toISOString() : null
      });
      if (insertOrderError) return `Could not place the order: ${insertOrderError.message}`;
      if (cashOnDelivery) {
        // Same alert as a non-super user ticking COD on the order card. Never blocks the order.
        try {
          await supabase.rpc('_telegram_send_message', {
            p_text: `💵 COD order\n${botStaffName(psid)} saved order ${orderNo} (${customerName}) as cash on delivery - the customer asked for it. Staff review needed.\nTotal: PHP ${estimatedTotal.toFixed(2)}`
          });
        } catch (_) { /* alert only */ }
      }

      // Feeds the CRM too - a customer who goes straight to ordering without an earlier
      // save_customer_info call still ends up on file for next time. Never raises past this
      // point - a CRM write failure must not undo/block the order that was just placed. Address
      // is only included when this order actually had one (Delivery) - a Pickup order leaves any
      // previously-saved CRM address alone rather than clobbering it with null.
      const crmUpdate: Record<string, unknown> = { CustomerName: customerName, CustomerNameSource: 'CustomerProvided', CustomerPhone: customerPhoneRaw };
      if (fulfillmentType === 'Delivery' && deliveryAddress) crmUpdate.CustomerAddress = deliveryAddress;
      await supabase.from('ChatbotConversations').update(crmUpdate).eq('Psid', psid);

      const { error: insertLinesError } = await supabase
        .from('AutomatedOrderLines')
        .insert(orderLines.map((l) => ({ ...l, OrderNo: orderNo })));
      if (insertLinesError) return `Order ${orderNo} was created but its items could not be saved (${insertLinesError.message}) - tell the customer staff will fix this manually.`;

      // Marks this order as awaiting the customer's confirmation reply to the message you're about
      // to send (see the PLACING ORDERS rule for what that message must contain) - the webhook's
      // reply-interception logic (facebook-messenger-webhook/index.ts) picks up a later "yes" reply
      // against this exact timestamp (same isAffirmativeReply/staleness-guard mechanism the
      // deterministic payment-screenshot receipt already uses - sql/supabase_gma_conversation_
      // receipt_confirmation.sql), so staff still see the "customer confirmed" badge in GMA
      // Conversations even though THIS reply is composed by you, not the deterministic ack.
      await supabase.from('AutomatedOrders').update({ ReceiptConfirmationRequestedAtUtc: new Date().toISOString() }).eq('OrderNo', orderNo);

      // No link after all (online payment switched off this moment, or the lookup failed): an ordinary
      // draft for staff, so it isn't auto-cancelled for not using a link the customer never got.
      const payLink = payOnline ? (await getOrderPayment(supabase, orderNo))?.payLink : null;
      if (payOnline && !payLink) {
        await supabase.from('AutomatedOrders').update({ AwaitingOnlinePaymentSinceUtc: null }).eq('OrderNo', orderNo);
      }

      return JSON.stringify({
        ok: true,
        orderNo,
        estimatedTotal,
        pricing: wholesale ? 'wholesale' : 'retail',
        lines: orderLines.map((l) => ({ item: l.ItemName, quantity: l.Quantity, price: l.Price })),
        status: cashOnDelivery ? 'Saved as cash on delivery - waiting for staff to review and confirm' : payLink ? 'Saved unpaid - waiting for online payment' : 'Saved - waiting for staff to review and confirm',
        ...(cashOnDelivery ? { cashOnDelivery: true } : {}),
        ...(payLink ? {
          payLink,
          downPayment: Math.ceil(estimatedTotal / 2),
          requiresStaffReview: orderLines.some((l) => l.ItemCode === null)
        } : {}),
        ...(payOnline && !payLink ? { paymentNote: 'The pay link is not available. Ask them to use the usual payment methods in STORE INFO and send a screenshot.' } : {}),
        // Portal-rendered receipt (docs/online-order-receipt.html), NOT Pancake's own order_link -
        // per direct decision, never share that. See the PLACING ORDERS rule - share this AND ask
        // for confirmation in your reply, don't just mention the order number.
        receiptUrl: `https://rspetstop.com/online-order-receipt.html?order=${encodeURIComponent(orderNo)}`,
        // Sent word for word before the confirmation ask (PLACING ORDERS receipt rule).
        policyNote: ORDER_POLICY_NOTE
      });
    }
    case 'check_online_payment': {
      // The sandbox always says yes, so the flow can be tried before Live mode is on.
      if (simulate) return JSON.stringify({ available: true, note: 'SANDBOX MODE - shown as available so this flow can be tested.' });
      const { data, error } = await supabase.rpc('_xendit_online_payment_open');
      return JSON.stringify({ available: !error && data === true });
    }
    case 'modify_order': {
      // Per "can vic ai bot do modify order too? and requote accordingly". A draft (staff haven't clicked
      // Confirm Order yet - PancakeSyncStatus 'Not Pushed') is changed right away and re-confirmed like a new
      // order. A confirmed order is already in Online Orders (production / stock may be moving), so the bot
      // only quotes it (+ the PHP 150 change fee, ORDER POLICIES) and sends the change to staff, who apply
      // it with the Online Orders line editing (sql/supabase_online_order_line_edit.sql).
      const orderNo = String(input.order_no ?? '').trim();
      const changeSummary = String(input.change_summary ?? '').trim().slice(0, 500);
      const apply = input.apply === true;
      const items = Array.isArray(input.items) ? (input.items as BotOrderItemInput[]) : [];
      if (!orderNo) return 'No order_no provided - ask the customer which order they want to change.';
      if (!/^[A-Za-z0-9-]+$/.test(orderNo)) return `"${orderNo}" isn't a valid order number - ask the customer for it again (e.g. AO-00084).`;
      if (items.length === 0) return 'Cannot change the order - pass the complete new list of items (at least one). To cancel the whole order, escalate to staff instead.';
      if (!(await orderBelongsToChat(supabase, psid, [orderNo], simulate))) return ORDER_NOT_VERIFIED_RESULT;

      const { data: order, error: orderError } = await supabase
        .from('AutomatedOrders')
        .select('OrderNo, Status, PancakeSyncStatus, PancakeReceiptNo, EstimatedTotal, DeliveryFee, CustomerName, Notes, IsWholesale')
        .or(`OrderNo.eq.${orderNo},PancakeReceiptNo.eq.${orderNo}`)
        .limit(1)
        .maybeSingle();
      if (orderError) return `Could not look up the order: ${orderError.message}`;
      if (!order) return `Order ${orderNo} isn't an order from a chat (e.g. a walk-in / advance order), so it can't be changed here - follow WALK-IN / ADVANCE ORDERS: confirm their receipt and the exact change, then escalate_to_staff.`;
      if (['Completed', 'Cancelled'].includes(String(order.Status ?? ''))) {
        return JSON.stringify({ ok: false, reason: `Order ${order.OrderNo} is ${order.Status} and can't be changed.` });
      }

      // Keeps the order's own pricing (retail / wholesale) unless the customer switches it.
      const pricingInput = String(input.pricing ?? '').trim().toLowerCase();
      const wholesale = pricingInput === 'wholesale' || pricingInput === 'retail' ? pricingInput === 'wholesale' : order.IsWholesale === true;
      const built = await buildBotOrderLines(supabase, items, { wholesale });
      if (typeof built === 'string') return built.replace(/Cannot save the order/g, 'Cannot change the order');
      const { orderLines, estimatedTotal: itemsTotal } = built;
      const pricingLabel = wholesale ? 'wholesale' : 'retail';
      const deliveryFee = Number(order.DeliveryFee) || 0;
      const isDraft = order.PancakeSyncStatus === 'Not Pushed';
      const receiptUrl = `https://rspetstop.com/online-order-receipt.html?order=${encodeURIComponent(order.OrderNo)}`;
      const lineSummary = orderLines.map((l) => `${l.ItemName}${l.Notes ? ` (${l.Notes})` : ''} x${l.Quantity} @ PHP ${l.Price.toFixed(2)}`).join('; ');

      const { data: payRows } = await supabase.from('AutomatedOrderPayments').select('Amount').eq('OrderNo', order.OrderNo);
      let amountPaid = ((payRows ?? []) as Array<{ Amount: number }>).reduce((n, p) => n + (Number(p.Amount) || 0), 0);

      if (isDraft) {
        const newTotal = itemsTotal + deliveryFee;
        const quote = {
          ok: true,
          mode: 'draft',
          orderNo: order.OrderNo,
          pricing: pricingLabel,
          previousTotal: Number(order.EstimatedTotal) || 0,
          itemsTotal,
          deliveryFee,
          newTotal,
          amountPaid,
          balance: newTotal - amountPaid,
          newLines: orderLines.map((l) => ({ item: l.ItemName, quantity: l.Quantity, price: l.Price, notes: l.Notes }))
        };
        if (!apply) {
          return JSON.stringify({ ...quote, applied: false, next: 'QUOTE ONLY - the order was NOT changed. Never tell the customer it was changed/fixed. If they already asked for this change, call modify_order again now with the same items and apply=true (a draft is changed right away). If they only asked "how much if...", show the new item list and newTotal (and the balance if they already paid - a negative balance means they paid more than the new total; staff will sort out the difference) and ask if they want it.' });
        }
        if (simulate) return `SANDBOX MODE - order ${order.OrderNo} was not changed. If this were live its items would be replaced and the new total would be PHP ${newTotal.toFixed(2)}.`;

        // New lines first, then the old ones - a failed insert never leaves the order empty.
        const { data: oldLines } = await supabase.from('AutomatedOrderLines').select('EntryNo').eq('OrderNo', order.OrderNo);
        const { error: insertError } = await supabase
          .from('AutomatedOrderLines')
          .insert(orderLines.map((l) => ({ ...l, OrderNo: order.OrderNo })));
        if (insertError) return `Could not change the order (${insertError.message}) - nothing was changed. Tell the customer staff will update it.`;
        const oldIds = ((oldLines ?? []) as Array<{ EntryNo: number }>).map((l) => l.EntryNo);
        if (oldIds.length) await supabase.from('AutomatedOrderLines').delete().eq('OrderNo', order.OrderNo).in('EntryNo', oldIds);

        const stamp = new Date().toISOString();
        const changeNote = `[${botStaffName(psid)} changed the order ${stamp.slice(0, 10)}: ${changeSummary || 'items updated'}${wholesale !== (order.IsWholesale === true) ? ` - now ${pricingLabel.toUpperCase()} pricing` : ''}]`;
        await supabase.from('AutomatedOrders').update({
          EstimatedTotal: newTotal,
          IsWholesale: wholesale,
          Notes: [String(order.Notes ?? '').trim(), changeNote].filter(Boolean).join('\n').slice(0, 2000),
          UpdatedAtUtc: stamp,
          // The customer re-confirms the changed order (same "Reply YES" flow as create_order).
          ReceiptConfirmationRequestedAtUtc: stamp
        }).eq('OrderNo', order.OrderNo);

        return JSON.stringify({ ...quote, applied: true, receiptUrl, policyNote: ORDER_POLICY_NOTE, next: 'The order is updated. Recap the new items and newTotal (and balance), share receiptUrl as their updated receipt, add policyNote word for word on its own line, and ask them to confirm everything is correct (Reply YES). Staff still review and confirm it.' });
      }

      // Confirmed order: quote + change request only.
      const liveId = String(order.PancakeReceiptNo ?? '').trim() || order.OrderNo;
      const { data: live } = await supabase.from('OnlineOrders').select('Status, MoneyToCollect, AmountPaid').eq('OrderID', liveId).maybeSingle();
      const liveStatus = String(live?.Status ?? '').trim().toLowerCase();
      if (['shipped', 'delivered', 'completed', 'received', 'canceled', 'cancelled', 'returned', 'returning'].includes(liveStatus)) {
        return JSON.stringify({ ok: false, reason: `Order ${order.OrderNo} is already ${live?.Status}, so it can't be changed anymore. If something is wrong with what they received, escalate to staff.` });
      }
      if (live?.AmountPaid != null) amountPaid = Number(live.AmountPaid) || 0;
      const currentTotal = live?.MoneyToCollect != null ? Number(live.MoneyToCollect) || 0 : Number(order.EstimatedTotal) || 0;
      const newTotal = itemsTotal + deliveryFee + ORDER_CHANGE_FEE;
      const quote = {
        ok: true,
        mode: 'change_request',
        orderNo: order.OrderNo,
        pricing: pricingLabel,
        currentTotal,
        itemsTotal,
        deliveryFee,
        changeFee: ORDER_CHANGE_FEE,
        newTotal,
        amountPaid,
        balance: newTotal - amountPaid,
        newLines: orderLines.map((l) => ({ item: l.ItemName, quantity: l.Quantity, price: l.Price, notes: l.Notes }))
      };
      if (!apply) {
        return JSON.stringify({ ...quote, applied: false, next: `Nothing changed yet. This order is already confirmed, so per ORDER POLICIES the change costs PHP ${ORDER_CHANGE_FEE} (already in newTotal). Show the new items, the change fee and newTotal (and balance), mention staff need to check it's not already in production, and ask them to confirm. Only then call modify_order again with apply=true.` });
      }
      if (simulate) return `SANDBOX MODE - no change request was sent. If this were live, staff would be asked to change order ${order.OrderNo} to: ${lineSummary} (new total PHP ${newTotal.toFixed(2)} incl. the PHP ${ORDER_CHANGE_FEE} change fee).`;

      await supabase
        .from('ChatbotConversations')
        .update({ Status: 'Escalated', EscalatedAtUtc: new Date().toISOString(), EscalationCheckinSentAtUtc: null })
        .eq('Psid', psid);
      await supabase.rpc('_telegram_send_message', {
        p_text: `Order change request - ${order.OrderNo} (${order.CustomerName ?? ''}, status ${live?.Status ?? order.Status ?? '?'}, PSID ${psid}).\n`
          + `Asked: ${changeSummary || '-'}\nNew items (${pricingLabel.toUpperCase()} pricing): ${lineSummary}\n`
          + `Quoted: items PHP ${itemsTotal.toFixed(2)} + delivery PHP ${deliveryFee.toFixed(2)} + change fee PHP ${ORDER_CHANGE_FEE} = PHP ${newTotal.toFixed(2)} (was PHP ${currentTotal.toFixed(2)}, paid PHP ${amountPaid.toFixed(2)}).\n`
          + 'Apply it on the Online Order card (Lines) if it can still be changed, then confirm with the customer.'
      });
      return JSON.stringify({ ...quote, applied: false, changeRequested: true, next: 'Sent to staff - the order is NOT changed yet. Tell the customer their change request (with the quoted newTotal incl. the change fee) is with our team, who will check it can still be changed (not already in production), update the order and confirm with them here.' });
    }
    case 'schedule_follow_up': {
      if (!followUpSettings?.CommittedEnabled) {
        return 'Follow-up scheduling is turned off in the store settings right now - do not promise a callback. Let the customer know a team member will follow up if needed, or just continue helping them now.';
      }
      const hours = Math.min(168, Math.max(1, Number(input.hours_from_now) || 24));
      const reason = String(input.reason ?? 'Follow up with the customer as promised.').slice(0, 1000);
      if (simulate) {
        return `SANDBOX MODE - no real follow-up was scheduled. If this were live, a follow-up would fire in about ${hours} hour(s): "${reason}"`;
      }
      const dueAtUtc = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
      const { error } = await supabase
        .from('ChatbotFollowUps')
        .insert({ Psid: psid, FollowUpType: 'Committed', DueAtUtc: dueAtUtc, Reason: reason, Status: 'Pending' });
      if (error) return `Could not schedule the follow-up: ${error.message}`;
      return `Follow-up scheduled for about ${hours} hour(s) from now.`;
    }
    case 'get_delivery_scheduling_options': {
      const orderNo = String(input.order_no ?? '').trim();
      if (!orderNo) return 'No order number provided.';
      if (!(await orderBelongsToChat(supabase, psid, [orderNo], simulate))) return ORDER_NOT_VERIFIED_RESULT;

      // GMA order (from a chat - draft or confirmed): fee from the customer's pin, works before confirmation.
      const gmaOrder = await findGmaOrder(supabase, orderNo);
      if (gmaOrder) {
        if (['Completed', 'Cancelled'].includes(gmaOrder.Status ?? '')) {
          return JSON.stringify({ eligible: false, reason: `This order is ${gmaOrder.Status}.`, orderNo: gmaOrder.OrderNo });
        }
        if (gmaOrder.FulfillmentType === 'Pickup') {
          return JSON.stringify({ eligible: false, reason: 'This is a pickup order - confirm with the customer before switching it to delivery (staff can change it).', orderNo: gmaOrder.OrderNo });
        }
        const [feeInfo, scheduledFor, pending] = await Promise.all([
          gmaOrderDeliveryFee(supabase, gmaOrder),
          upcomingStopDate(supabase, gmaOrder),
          pendingPinFor(supabase, psid, gmaOrder.OrderNo)
        ]);
        const pendingFee = pending ? await gmaOrderDeliveryFee(supabase, gmaOrder, { lat: pending.Latitude, lng: pending.Longitude }) : null;
        return JSON.stringify({
          // A new pin sent after booking, not applied until the customer confirms (confirm_new_pin).
          pendingLocationUpdate: pending
            ? { address: pending.Address, landmark: pending.Notes, newDeliveryFee: pendingFee?.fee ?? null }
            : null,
          eligible: true,
          orderNo: gmaOrder.OrderNo,
          branch: gmaOrder.Location === 'Amaya' ? 'Amaya' : 'GMA',
          deliveryFee: feeInfo?.fee ?? null,
          deliveryFeeMeasuredTo: feeInfo?.measuredTo ?? null,
          distanceKm: feeInfo?.distanceKm ?? null,
          hasPinnedLocation: gmaOrder.DeliveryLatitude != null,
          currentlyScheduledFor: scheduledFor,
          candidateDates: await nextDeliveryDates(supabase)
        });
      }

      const { data, error } = await supabase.rpc('public_get_delivery_scheduling_options', { p_order_id: orderNo });
      if (error) return `Lookup failed: ${error.message}`;
      if (!data || data.length === 0) return 'No order found with that number.';

      const first = data[0];
      if (!first.eligible) {
        return JSON.stringify({ eligible: false, reason: first.reason, orderId: first.order_id, customerName: first.customer_name });
      }

      // The order may not have a DeliveryFee recorded yet (Pancake/staff hasn't set one) - treat
      // both null AND 0 as "not set" (an unset numeric column defaults to 0, not null, so a bare
      // null check would wrongly quote a real order as free delivery) and fall back to the same
      // distance-based estimate compute_delivery_quote already does, using the order's own branch/
      // shipping address instead of asking the customer to retype them. If a real positive fee IS
      // already on the order, that's authoritative and used as-is (no reason to second-guess an
      // amount that may already be reflected in MoneyToCollect).
      let deliveryFee = first.delivery_fee;
      let deliveryFeeIsEstimate = false;
      if (!(Number(deliveryFee) > 0)) {
        const quote = await computeDeliveryQuote(supabase, {
          origin_location: first.warehouse_name,
          destination_address: first.shipping_address
        });
        if (quote.ok) {
          deliveryFee = quote.estimatedFee;
          deliveryFeeIsEstimate = true;
        }
      }

      return JSON.stringify({
        eligible: true,
        orderId: first.order_id,
        customerName: first.customer_name,
        deliveryFee,
        deliveryFeeIsEstimate,
        candidateDates: data.map((row: { candidate_date: string }) => row.candidate_date)
      });
    }
    case 'get_delivery_schedule_status': {
      const orderNo = String(input.order_no ?? '').trim();
      if (!orderNo) return 'No order number provided.';
      if (!(await orderBelongsToChat(supabase, psid, [orderNo], simulate))) return ORDER_NOT_VERIFIED_RESULT;
      const { data, error } = await supabase.rpc('public_get_delivery_schedule_status', { p_order_id: orderNo });
      if (error) return `Lookup failed: ${error.message}`;
      if (!data || data.length === 0 || !data[0].found) return 'No order found with that number.';
      return JSON.stringify(data[0]);
    }
    case 'schedule_delivery_date': {
      const orderNo = String(input.order_no ?? '').trim();
      const deliveryDate = String(input.delivery_date ?? '').trim();
      if (!orderNo || !deliveryDate) return 'Both an order number and a delivery date are required.';

      if (simulate) {
        return `SANDBOX MODE - no real delivery was booked. If this were live, Order ${orderNo} would be scheduled for delivery on ${deliveryDate}, and staff would be notified via Telegram.`;
      }
      if (!(await orderBelongsToChat(supabase, psid, [orderNo], simulate))) return ORDER_NOT_VERIFIED_RESULT;

      // GMA order: book with the customer's pin + its fee (moves an existing stop - same date = just
      // refreshes the pin and fee, e.g. after a re-pin).
      const gmaOrder = await findGmaOrder(supabase, orderNo);
      if (gmaOrder) {
        // confirm_new_pin: the customer confirmed a re-pin sent after booking - book with THAT pin.
        const pending = input.confirm_new_pin === true ? await pendingPinFor(supabase, psid, gmaOrder.OrderNo) : null;
        if (input.confirm_new_pin === true && !pending) {
          return 'There is no new pinned location waiting for confirmation on this order - nothing was changed.';
        }
        const pin = pending
          ? { lat: pending.Latitude, lng: pending.Longitude, address: pending.Address, notes: pending.Notes }
          : gmaOrder.DeliveryLatitude != null && gmaOrder.DeliveryLongitude != null
            ? { lat: gmaOrder.DeliveryLatitude, lng: gmaOrder.DeliveryLongitude, address: gmaOrder.DeliveryAddress, notes: gmaOrder.DeliveryLandmark }
            : null;
        const feeInfo = await gmaOrderDeliveryFee(supabase, gmaOrder, pin ? { lat: Number(pin.lat), lng: Number(pin.lng) } : null);
        const hasPin = !!pin;
        const { data: booked, error: bookError } = await supabase.rpc('service_book_delivery_from_pin', {
          p_order_no: gmaOrder.OrderNo,
          p_delivery_date: deliveryDate,
          p_latitude: pin?.lat ?? null,
          p_longitude: pin?.lng ?? null,
          p_address: pin?.address ?? null,
          p_notes: pin?.notes ?? null,
          p_delivery_fee: feeInfo?.fee ?? null
        });
        if (bookError) return `Could not schedule that date: ${bookError.message}`;
        const row = booked?.[0] ?? {};
        if (pending) {
          await supabase.from('ChatbotLocationRequests').update({ NeedsConfirmation: false }).eq('Token', pending.Token);
        }
        await supabase.rpc('_telegram_send_message', {
          p_text: `Customer ${row.moved ? 're' : 'self-'}scheduled a delivery via the Messenger AI assistant: Order ${gmaOrder.OrderNo} for ${deliveryDate}`
            + (feeInfo ? `, delivery fee ₱${feeInfo.fee} (measured to their ${feeInfo.measuredTo})` : '')
            + (hasPin ? `. ${pending ? 'Customer confirmed their NEW pin: ' : 'Pin: '}https://www.google.com/maps?q=${pin!.lat},${pin!.lng}` : '. No map pin yet.')
            + (row.fee_note?.startsWith('Booked, but') ? ` NOTE: ${row.fee_note}` : '')
        });
        return JSON.stringify({
          ok: true,
          orderNo: gmaOrder.OrderNo,
          deliveryDate,
          rescheduled: !!row.moved,
          deliveryFee: row.fee_note?.startsWith('Booked, but') ? null : (feeInfo?.fee ?? null),
          note: row.fee_note ?? null
        });
      }

      const { data, error } = await supabase.rpc('public_schedule_online_order_delivery', {
        p_order_id: orderNo,
        p_delivery_date: deliveryDate
      });
      if (error) return `Could not schedule that date: ${error.message}`;

      // No staff reviews this before it happens (unlike the staff-only Delivery calendar booking
      // flow) - notify staff immediately, same _telegram_send_message escalate_to_staff already
      // uses, so an unusual self-booking doesn't go unnoticed until someone happens to open the
      // calendar page.
      await supabase.rpc('_telegram_send_message', {
        p_text: `Customer self-scheduled a delivery via the Messenger AI assistant: Order ${orderNo} for ${deliveryDate}.`
      });

      return JSON.stringify({ ok: true, ...(data?.[0] ?? {}) });
    }
    default:
      return `Unknown tool: ${name}`;
  }
}

export interface RunChatbotTurnParams {
  supabase: SupabaseClient;
  anthropic: Anthropic;
  model: string;
  psid: string;
  // See ExecuteToolParams.pageId - only create_order actually uses it. Optional/blank in the
  // sandbox, where create_order is always simulated regardless.
  pageId?: string;
  messages: Anthropic.MessageParam[];
  followUpSettings: Record<string, unknown> | null;
  aiSettings?: Record<string, unknown> | null;
  systemBlocks: unknown;
  simulate?: boolean;
  pageAccessToken?: string;
  graphVersion?: string;
  // Restricts which tools Claude may call this turn (by name) - omitted = all of TOOLS. Used by the
  // Facebook comment auto-reply (facebook-messenger-webhook/comments.ts), which has no real PSID
  // yet when it runs, so it only gets the read-only lookup/quote tools.
  allowedToolNames?: string[];
  // Channel-only tools that are NOT part of the shared TOOLS list - e.g. Portal Chat's real
  // Purchase Order tools (portal-chat-alice-reply/po-tools.ts). They're added only by the caller
  // that passes them, so Messenger / the website widget can never see or call them, and they run
  // through extraToolExecutor (not executeTool), so `simulate` doesn't apply to them.
  extraTools?: Anthropic.Tool[];
  extraToolExecutor?: (name: string, input: Record<string, unknown>) => Promise<string>;
  // Per-caller overrides (default MAX_TOOL_ITERATIONS / MAX_TOKENS) - Portal Chat's PO builder
  // needs more tool rounds and a longer reply to match a 15-line list.
  maxToolIterations?: number;
  maxTokens?: number;
}

// Read-only tools only (catalog lookups + price quotes) - no order/escalation/follow-up side effects.
export const READ_ONLY_TOOL_NAMES = [
  'search_items',
  'list_categories',
  'list_aquarium_sets',
  'list_new_arrivals',
  'list_items_in_category',
  'compute_aquarium_quote',
  'compute_sump_quote',
  'compute_sticker_quote',
  'compute_repair_quote',
  'check_online_payment'
];

// Saves every tool the bot ran (ChatbotToolCalls, sql/supabase_chatbot_set_parts_and_tool_log.sql) -
// chat history keeps only the text, so this is the only record of what the bot actually did (AO-00121:
// "naayos ko na po" after a quote-only modify_order). Never fails the turn; ~1 in 200 calls purges rows
// older than 90 days.
async function logToolCall(supabase: SupabaseClient, psid: string, name: string, input: unknown, result: string, simulate: boolean) {
  try {
    const { error } = await supabase.from('ChatbotToolCalls').insert({
      Psid: psid || null,
      ToolName: name,
      Input: input ?? null,
      Result: String(result ?? '').slice(0, 8000),
      Simulated: simulate
    });
    if (error) console.error('ChatbotToolCalls insert failed:', error.message);
    if (Math.random() < 0.005) {
      await supabase.from('ChatbotToolCalls').delete().lt('CreatedAtUtc', new Date(Date.now() - 90 * 86400000).toISOString());
    }
  } catch (e) {
    console.error('ChatbotToolCalls log failed:', e);
  }
}

// The actual Claude tool-use loop, shared verbatim by the real webhook and the sandbox - history
// loading/saving and any Facebook-specific side effects (sending the final reply, updating
// ChatbotConversations) stay in each caller, since those differ between the two.
export async function runChatbotTurn(params: RunChatbotTurnParams): Promise<string> {
  const { supabase, anthropic, model, psid, pageId, messages, followUpSettings, aiSettings, systemBlocks, simulate = false, pageAccessToken, graphVersion, allowedToolNames, extraTools, extraToolExecutor, maxToolIterations = MAX_TOOL_ITERATIONS, maxTokens = MAX_TOKENS } = params;
  let finalText = "Sorry, I'm having trouble responding right now - a team member will follow up with you shortly.";
  const baseTools = allowedToolNames ? TOOLS.filter((t) => allowedToolNames.includes(t.name)) : TOOLS;
  const extraToolNames = new Set((extraTools ?? []).map((t) => t.name));
  const tools = extraTools?.length ? [...baseTools.filter((t) => !extraToolNames.has(t.name)), ...extraTools] : baseTools;

  for (let i = 0; i < maxToolIterations; i++) {
    const response = await anthropic.messages.create({
      model,
      max_tokens: maxTokens,
      system: systemBlocks as never,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'low' },
      tools,
      messages
    });

    if (response.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: response.content });
      continue;
    }

    if (response.stop_reason !== 'tool_use') {
      // Duck-typed rather than annotated as Anthropic.TextBlock - avoids depending on an
      // unverified type name for what's a purely internal extraction.
      const textBlocks = response.content.filter((b) => b.type === 'text') as Array<{ text: string }>;
      finalText = textBlocks.map((b) => b.text).join('\n\n') || finalText;
      break;
    }

    messages.push({ role: 'assistant', content: response.content });

    const toolUseBlocks = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
    const toolResults: Anthropic.ToolResultBlockParam[] = [];
    for (const tool of toolUseBlocks) {
      if (!tools.some((t) => t.name === tool.name)) {
        toolResults.push({ type: 'tool_result', tool_use_id: tool.id, content: 'That tool is not available here.' });
        continue;
      }
      const isExtra = extraToolNames.has(tool.name) && !!extraToolExecutor;
      let result: string;
      if (isExtra) {
        try {
          result = await extraToolExecutor!(tool.name, tool.input as Record<string, unknown>);
        } catch (err) {
          result = `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      } else {
        result = await executeTool({
          supabase,
          psid,
          pageId,
          name: tool.name,
          input: tool.input as Record<string, unknown>,
          followUpSettings,
          aiSettings,
          simulate,
          pageAccessToken,
          graphVersion
        });
      }
      await logToolCall(supabase, psid, tool.name, tool.input, result, isExtra ? false : simulate);
      toolResults.push({ type: 'tool_result', tool_use_id: tool.id, content: result });
    }
    messages.push({ role: 'user', content: toolResults });
  }

  return finalText;
}
