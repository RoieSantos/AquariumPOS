-- Set Randy's display name (was lowercase "randy") so his 13th month payslip prints his full name.
-- Run BEFORE finalizing the 2026 13th month (the name is saved into each slip when finalized).
-- Safe to re-run.

update public."StaffUsers"
   set "DisplayName" = 'Randy Santos'
 where "Username" = 'randy';

select "Username", "DisplayName", "IsActive"
  from public."StaffUsers"
 where "Username" = 'randy';
