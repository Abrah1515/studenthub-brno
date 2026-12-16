-- Faculty schedules from the institutions' public 2026/2027 calendars.
-- Publish the backfill without new-term alerts for already announced periods.
do $backfill$
declare
  inserted_ids uuid[];
begin
  with faculty_sources(faculty_id, document_title, source_url) as (
    values
      ('mendelu-af', 'Harmonogram výuky AF MENDELU 2026/2027', 'https://af.mendelu.cz/student/studuji/harmonogram-vyuky/'),
      ('mendelu-ldf', 'Harmonogram výuky LDF MENDELU 2026/2027', 'https://ldf.mendelu.cz/student/harmonogram/'),
      ('mendelu-frrms', 'Harmonogram FRRMS MENDELU 2026/2027', 'https://frrms.mendelu.cz/student/prakticke-informace/'),
      ('mendelu-zf', 'Registrace a zápisy na ZF MENDELU', 'https://zf.mendelu.cz/registrace-a-zapisy/'),
      ('muni-fsps', 'Harmonogram akademického roku FSpS MU 2026/2027', 'https://www.fsps.muni.cz/studenti'),
      ('vetuni-fvhe', 'Rozpis výuky VETUNI pro akademický rok 2026/2027', 'https://www.vetuni.cz/files/articles/rozpis-vyuky-vetuni-2026-27-1763708605.pdf'),
      ('vetuni-fvl', 'Rozpis výuky VETUNI pro akademický rok 2026/2027', 'https://www.vetuni.cz/files/articles/rozpis-vyuky-vetuni-2026-27-1763708605.pdf')
  ), periods(faculty_id, event_key, category, semester, title, starts_on, ends_on, description) as (
    values
      ('mendelu-af', 'winter-exams', 'exam', 'autumn', 'Zkouškové období v zimním semestru · AF MENDELU', '2026-12-14', '2027-02-05', 'Období podle fakultního harmonogramu. Konkrétní zkoušku si ověřte v UIS.'),
      ('mendelu-af', 'spring-enrollment', 'course_enrollment', 'spring', 'E-zápis do letního semestru · AF MENDELU', '2027-02-08', '2027-02-14', 'Elektronický zápis do letního semestru probíhá v UIS.'),
      ('mendelu-af', 'spring-teaching', 'teaching', 'spring', 'Výuka v letním semestru · AF MENDELU', '2027-02-15', '2027-05-09', 'Rozvrhovaná výuka v prezenční formě. Pro kombinovanou formu uvádí fakulta začátek 12. února.'),
      ('mendelu-af', 'spring-exams', 'exam', 'spring', 'Zkouškové období v letním semestru pro nekončící studenty · AF MENDELU', '2027-05-10', '2027-07-02', 'Harmonogram pro končící studenty má samostatná období podle stupně studia.'),
      ('mendelu-ldf', 'winter-exams', 'exam', 'autumn', 'Zkouškové období v zimním semestru · LDF MENDELU', '2026-12-21', '2027-02-05', 'Období podle fakultního harmonogramu. Konkrétní zkoušku si ověřte v UIS.'),
      ('mendelu-ldf', 'spring-enrollment', 'course_enrollment', 'spring', 'E-zápis do letního semestru · LDF MENDELU', '2027-02-06', '2027-02-14', 'Fakulta uvádí možnost změn e-zápisu do 28. února.'),
      ('mendelu-ldf', 'spring-teaching', 'teaching', 'spring', 'Výuka v letním semestru · LDF MENDELU', '2027-02-15', '2027-05-21', 'Rozvrhovaná výuka v prezenční formě. Pro kombinovanou formu uvádí fakulta začátek 8. února.'),
      ('mendelu-ldf', 'spring-exams', 'exam', 'spring', 'Zkouškové období v letním semestru pro nekončící studenty · LDF MENDELU', '2027-05-24', '2027-07-09', 'Pro končící studenty platí samostatný fakultní harmonogram.'),
      ('mendelu-frrms', 'winter-exams', 'exam', 'autumn', 'Zkouškové období v zimním semestru · FRRMS MENDELU', '2026-12-28', '2027-02-05', 'Období podle fakultního harmonogramu. Konkrétní zkoušku si ověřte v UIS.'),
      ('mendelu-zf', 'spring-enrollment', 'course_enrollment', 'spring', 'E-zápis do letního semestru · ZF MENDELU', '2027-02-08', '2027-02-14', 'Zápis do semestru dokončete v UIS. Osobní čas zpřístupnění se může lišit.'),
      ('mendelu-zf', 'spring-enrollment-changes', 'enrollment_changes', 'spring', 'Změny po zápisu do letního semestru · ZF MENDELU', '2027-02-08', '2027-02-28', 'Fakultou zveřejněné období pro úpravu zapsaných předmětů a rozvrhu v UIS.'),
      ('muni-fsps', 'spring-registration', 'course_registration', 'spring', 'Registrace předmětů pro jarní semestr · FSpS MU', '2027-01-04', '2027-01-31', 'Rozmezí zveřejnila fakulta. Přesný čas zpřístupnění registrace je v IS MU.'),
      ('muni-fsps', 'spring-enrollment', 'course_enrollment', 'spring', 'Zápis předmětů v jarním semestru · FSpS MU', '2027-02-01', '2027-02-14', 'Přesný čas zpřístupnění zápisu je v IS MU.'),
      ('muni-fsps', 'spring-teaching', 'teaching', 'spring', 'Výuka v jarním semestru · FSpS MU', '2027-02-15', '2027-05-14', 'Období výuky podle harmonogramu FSpS MU.'),
      ('muni-fsps', 'spring-exams', 'exam', 'spring', 'Zkouškové období v jarním semestru · FSpS MU', '2027-05-17', '2027-07-04', 'Rozmezí podle harmonogramu fakulty. Konkrétní zkoušku si ověřte v IS MU.'),
      ('vetuni-fvl', 'winter-exams', 'exam', 'autumn', 'Zkouškové období v zimním semestru podle společného rozpisu · FVL VETUNI', '2027-01-04', '2027-02-05', 'Společný rozpis pro 1.–5. ročník magisterského, 1.–3. ročník bakalářského a 1.–2. ročník navazujícího magisterského studia. Pro zvláštní rozpisy a konkrétní zkoušky použijte IS/STAG.'),
      ('vetuni-fvl', 'spring-teaching', 'teaching', 'spring', 'Výuka v letním semestru podle společného rozpisu · FVL VETUNI', '2027-02-15', '2027-05-21', 'Společný rozpis pro 1.–5. ročník magisterského, 1.–2. ročník bakalářského a 1. ročník navazujícího magisterského studia. Vyšší končící ročníky mají zvláštní fakultní rozpis.'),
      ('vetuni-fvl', 'spring-exams', 'exam', 'spring', 'Zkouškové období v letním semestru podle společného rozpisu · FVL VETUNI', '2027-05-24', '2027-07-02', 'Společný rozpis pro 1.–5. ročník magisterského, 1.–2. ročník bakalářského a 1. ročník navazujícího magisterského studia. Vyšší končící ročníky mají zvláštní fakultní rozpis.'),
      ('vetuni-fvhe', 'winter-exams', 'exam', 'autumn', 'Zkouškové období v zimním semestru podle společného rozpisu · FVHE VETUNI', '2027-01-04', '2027-02-05', 'Společný rozpis pro 1.–5. ročník magisterského, 1.–3. ročník bakalářského a 1.–2. ročník navazujícího magisterského studia. Pro zvláštní rozpisy a konkrétní zkoušky použijte IS/STAG.'),
      ('vetuni-fvhe', 'spring-teaching', 'teaching', 'spring', 'Výuka v letním semestru podle společného rozpisu · FVHE VETUNI', '2027-02-15', '2027-05-21', 'Společný rozpis pro 1.–5. ročník magisterského, 1.–2. ročník bakalářského a 1. ročník navazujícího magisterského studia. Vyšší končící ročníky mají zvláštní fakultní rozpis.'),
      ('vetuni-fvhe', 'spring-exams', 'exam', 'spring', 'Zkouškové období v letním semestru podle společného rozpisu · FVHE VETUNI', '2027-05-24', '2027-07-02', 'Společný rozpis pro 1.–5. ročník magisterského, 1.–2. ročník bakalářského a 1. ročník navazujícího magisterského studia. Vyšší končící ročníky mají zvláštní fakultní rozpis.')
  ), planned as (
    select
      p.*, f.university_id, f.short_name as faculty_name, s.document_title, s.source_url, cs.id as source_id,
      'brno-faculty-2026-27-' || p.faculty_id || '-' || p.event_key as external_id,
      p.starts_on::date::timestamp at time zone 'Europe/Prague' as starts_at,
      ((p.ends_on::date + 1)::timestamp at time zone 'Europe/Prague') - interval '1 second' as ends_at
    from periods p
    join faculty_sources s on s.faculty_id = p.faculty_id
    join public.faculties f on f.id = p.faculty_id and f.is_active
    left join public.content_sources cs on cs.id = 'src-' || p.faculty_id
  ), inserted as (
    insert into public.academic_events (
      id, external_id, title, description, category, school, faculty, starts_at, ends_at,
      source_id, source_name, source_url, source_document_title, status, verification_status,
      all_day, timezone, academic_year, semester, scope_type, university_id, faculty_id, city_id,
      is_demo, is_cancelled, manual_override, confidence, last_verified_at
    )
    select
      md5(p.external_id)::uuid, p.external_id, p.title, p.description, p.category::public.event_category,
      upper(p.university_id), p.faculty_name, p.starts_at, p.ends_at, p.source_id,
      'Oficiální harmonogram školy', p.source_url, p.document_title, 'pending', 'verified',
      true, 'Europe/Prague', '2026/2027', p.semester, 'faculty', p.university_id, p.faculty_id, 'brno',
      false, false, true, 0.99, now()
    from planned p
    where not exists (
      select 1
      from public.academic_events e
      where e.faculty_id = p.faculty_id
        and e.academic_year = '2026/2027'
        and e.scope_type = 'faculty'
        and e.category = p.category::public.event_category
        and e.status = 'approved'
        and e.verification_status = 'verified'
        and e.is_cancelled = false
        and (e.starts_at at time zone 'Europe/Prague')::date = p.starts_on::date
        and (coalesce(e.ends_at, e.starts_at) at time zone 'Europe/Prague')::date = p.ends_on::date
    )
    on conflict do nothing
    returning id
  )
  select array_agg(id) into inserted_ids from inserted;

  update public.academic_events
  set status = 'approved'
  where id = any(inserted_ids);
end;
$backfill$;
