import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { parseHtml } from "@/lib/sources/connectors/html";
import { parsePdf } from "@/lib/sources/connectors/pdf";
import { partitionEventsForMonitoring } from "@/lib/sources/publish-policy";
import { contentSources } from "@/lib/sources/registry";

const categoryCode = { "Výuka": "teaching", "Zkouškové období": "exam", "Registrace předmětů": "course_registration" } as const;

function sqlStatements(sql: string) {
  const statements: string[] = []; let current = ""; let single = false; let double = false; let dollar = ""; let lineComment = false; let blockComment = false;
  for (let index = 0; index < sql.length; index += 1) {
    const char = sql[index]; const next = sql[index + 1] || "";
    if (lineComment) { current += char; if (char === "\n") lineComment = false; continue; }
    if (blockComment) { current += char; if (char === "*" && next === "/") { current += next; index += 1; blockComment = false; } continue; }
    if (!single && !double && !dollar && char === "-" && next === "-") { current += char + next; index += 1; lineComment = true; continue; }
    if (!single && !double && !dollar && char === "/" && next === "*") { current += char + next; index += 1; blockComment = true; continue; }
    if (!single && !double) {
      if (dollar && sql.startsWith(dollar, index)) { current += dollar; index += dollar.length - 1; dollar = ""; continue; }
      if (!dollar && char === "$") { const match = sql.slice(index).match(/^\$[a-zA-Z0-9_]*\$/); if (match) { dollar = match[0]; current += dollar; index += dollar.length - 1; continue; } }
    }
    if (!double && !dollar && char === "'" && next === "'") { current += char + next; index += 1; continue; }
    if (!double && !dollar && char === "'") single = !single;
    if (!single && !dollar && char === "\"") double = !double;
    if (char === ";" && !single && !double && !dollar) { if (current.trim()) statements.push(current.trim()); current = ""; } else current += char;
  }
  if (current.trim()) statements.push(current.trim()); return statements;
}

describe("PostgreSQL migrace, seed, fixture synchronizace a RLS", () => {
  it("projde celý databázový tok na skutečném PostgreSQL enginu", { timeout: 60_000 }, async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        create role anon nologin;
        create role authenticated nologin;
        create role service_role nologin bypassrls;
        create schema auth;
        create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb not null default '{}'::jsonb);
        create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade);
        create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), current_user)::text $$;
        grant usage on schema public, auth to anon, authenticated, service_role;
        grant all on auth.sessions to service_role;
      `);
      const files = (await readdir("supabase/migrations")).filter((file) => file.endsWith(".sql")).sort();
      expect(files).toHaveLength(69);
      // PGlite does not provide the production pg_cron/pg_net extensions. Dedicated
      // unit tests verify both scheduler migrations and their Vault-only secrets.
      for (const file of files.filter((file) => !file.includes("_scheduler.sql") && !file.includes("_dispatcher.sql") && !file.includes("daily_vercel_calendar_review.sql"))) {
        const statements = sqlStatements(await readFile(`supabase/migrations/${file}`, "utf8"));
        for (let index = 0; index < statements.length; index += 1) {
          try { await db.exec(`${statements[index]};`); }
          catch (error) { throw new Error(`Migrace ${file}, příkaz ${index + 1} (${statements[index].slice(0, 180).replace(/\s+/g, " ")}) selhal: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
        }
      }
      for (const statement of sqlStatements(await readFile("supabase/migrations/202609180040_academic_calendar_ai_review.sql", "utf8"))) await db.exec(`${statement};`);
      await db.exec(await readFile("supabase/seed.sql", "utf8"));
      const facultyBackfill = "supabase/migrations/202612160001_brno_verified_faculty_periods.sql";
      const backfillRows = () => db.query<{ count: number; faculties: number }>(`
        select count(*)::int as count, count(distinct faculty_id)::int as faculties
        from public.academic_events
        where external_id like 'brno-faculty-2026-27-%' and city_id = 'brno'
          and status = 'approved' and verification_status = 'verified' and all_day
          and source_url is not null and scope_type = 'faculty' and manual_override
      `);
      expect((await backfillRows()).rows[0]).toEqual({ count: 21, faculties: 7 });
      const backfillDates = await db.query(`
        select (starts_at at time zone 'Europe/Prague')::date::text as start_on,
               (ends_at at time zone 'Europe/Prague')::date::text as end_on
        from public.academic_events
        where external_id = 'brno-faculty-2026-27-muni-fsps-spring-exams'
      `);
      expect(backfillDates.rows).toEqual([{ start_on: "2027-05-17", end_on: "2027-07-04" }]);
      await db.exec(await readFile(facultyBackfill, "utf8"));
      expect((await backfillRows()).rows[0]).toEqual({ count: 21, faculties: 7 });
      expect((await db.query<{ enabled:boolean;public_status:string;module_config:Record<string,boolean> }>("select enabled,public_status,module_config from public.cities where id='olomouc'")).rows[0]).toMatchObject({ enabled:true, public_status:"published", module_config:{ calendar:true, places:true, community:true, buddy:true, marketplace:true, housing:true, jobs:true, chat:true } });
      for (const table of ["places", "community_profiles", "anonymous_installations", "marketplace_listings", "place_submissions", "housing_listings"]) {
        expect((await db.query<{ column_default:string|null }>("select column_default from information_schema.columns where table_schema='public' and table_name=$1 and column_name='city_id'", [table])).rows[0].column_default).toBeNull();
      }
      const eventCountBeforeArchive = (await db.query<{ count: number }>("select count(*)::int as count from public.academic_events")).rows[0].count;
      await db.exec(`
        insert into public.academic_calendar_ai_runs(id,city_id,trigger_type,status,ai_provider) values
          ('77000000-0000-4000-8000-000000000001','brno','manual','completed','openai-responses'),
          ('77000000-0000-4000-8000-000000000002','brno','scheduled','completed','source-comparison-v2');
        insert into public.academic_calendar_ai_findings(id,run_id,city_id,difference,source_url,fingerprint,ai_reason,status) values
          ('77100000-0000-4000-8000-000000000001','77000000-0000-4000-8000-000000000001','brno','Starý neověřený návrh','https://example.com/old','legacy-ai-test','openai-responses','cannot_verify'),
          ('77100000-0000-4000-8000-000000000002','77000000-0000-4000-8000-000000000002','brno','Nové porovnání','https://example.com/new','source-comparison-test','source-comparison-v2','needs_review');
      `);
      for (const statement of sqlStatements(await readFile("supabase/migrations/202609200001_archive_legacy_ai_calendar_review.sql", "utf8"))) await db.exec(`${statement};`);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.academic_calendar_ai_runs where ai_provider='openai-responses'")).rows[0].count).toBe(0);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.academic_calendar_ai_findings where ai_reason='openai-responses'")).rows[0].count).toBe(0);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.academic_calendar_legacy_ai_archive")).rows[0].count).toBe(2);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.academic_calendar_ai_findings where ai_reason='source-comparison-v2'")).rows[0].count).toBe(1);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.academic_events")).rows[0].count).toBe(eventCountBeforeArchive);
      for (const statement of sqlStatements(await readFile("supabase/migrations/202609200001_archive_legacy_ai_calendar_review.sql", "utf8"))) await db.exec(`${statement};`);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.academic_calendar_legacy_ai_archive")).rows[0].count).toBe(2);
      await db.exec("delete from public.academic_calendar_ai_runs where id='77000000-0000-4000-8000-000000000002'");
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.places where status='approved' and is_demo=false")).rows[0].count).toBe(122);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.places where city_id='brno' and status='approved' and is_demo=false")).rows[0].count).toBe(46);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.places where city_id='olomouc' and status='approved' and is_demo=false")).rows[0].count).toBe(37);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.places where city_id='praha' and status='approved' and is_demo=false")).rows[0].count).toBe(25);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.places where city_id='ostrava' and status='approved' and is_demo=false")).rows[0].count).toBe(14);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.community_events where status='published' and source_type='external'")).rows[0].count).toBe(39);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.community_events where city_id='olomouc' and status='published' and source_type='external'")).rows[0].count).toBe(17);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.community_events where city_id='praha' and status='published' and source_type='external'")).rows[0].count).toBe(4);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.community_events where city_id='ostrava' and status='published' and source_type='external'")).rows[0].count).toBe(2);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.academic_events where city_id='olomouc' and university_id='upol' and academic_year='2026/2027'")).rows[0].count).toBe(22);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.academic_events where city_id='praha' and academic_year='2026/2027'")).rows[0].count).toBe(26);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.academic_events where city_id='ostrava' and academic_year='2026/2027'")).rows[0].count).toBe(21);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.faculties where university_id='upol' and is_active")).rows[0].count).toBe(8);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.faculties where university_id in ('cuni','cvut','vse','czu','vscht') and is_active")).rows[0].count).toBe(37);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.faculties where university_id in ('vsbtuo','osu') and is_active")).rows[0].count).toBe(13);
      expect((await db.query<{ count: number }>("select count(*)::int as count from (select city_id,dedupe_key from public.places where status='approved' and is_demo=false group by city_id,dedupe_key having count(*) > 1) duplicates")).rows[0].count).toBe(0);
      await db.exec(`
        insert into auth.users(id,email,email_confirmed_at) values
          ('71111111-1111-4111-8111-111111111111','faculty@example.cz',now()),
          ('71111111-1111-4111-8111-111111111112','city@example.cz',now()),
          ('71111111-1111-4111-8111-111111111113','super@example.cz',now()),
          ('71111111-1111-4111-8111-111111111114','student@example.cz',now());
        update public.profiles set role='faculty_editor', university_id='vut', faculty_id='vut-fekt', city_id='brno' where id='71111111-1111-4111-8111-111111111111';
        update public.profiles set role='city_editor', city_id='brno' where id='71111111-1111-4111-8111-111111111112';
        update public.profiles set username='trusted_student',display_name='Trusted Student',community_rules_accepted_at=now(),account_status='active',is_blocked=false where id='71111111-1111-4111-8111-111111111114';
      `);
      await db.query("select set_config('request.jwt.claim.role','service_role',false)");
      await db.exec("set role service_role");
      expect((await db.query<{ bootstrap_first_super_admin:{changed:boolean;role:string} }>("select public.bootstrap_first_super_admin($1,$2)",['71111111-1111-4111-8111-111111111113','První potvrzený superadmin'])).rows[0].bootstrap_first_super_admin).toEqual({changed:true,role:"super_admin"});
      expect((await db.query<{ bootstrap_first_super_admin:{changed:boolean;role:string} }>("select public.bootstrap_first_super_admin($1,$2)",['71111111-1111-4111-8111-111111111113','Idempotentní opakování'])).rows[0].bootstrap_first_super_admin).toEqual({changed:false,role:"super_admin"});
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.role','',false)");
      await expect(db.exec("update public.profiles set city_id=null where id='71111111-1111-4111-8111-111111111112'")).rejects.toThrow(/profiles_admin_scope_required/i);
      await expect(db.exec("update public.profiles set faculty_id=null where id='71111111-1111-4111-8111-111111111111'")).rejects.toThrow(/profiles_admin_scope_required/i);
      await expect(db.exec("update public.profiles set role='admin' where id='71111111-1111-4111-8111-111111111113'")).rejects.toThrow(/last_active_superadmin/i);
      await db.exec("insert into auth.sessions(user_id) values ('71111111-1111-4111-8111-111111111114')");
      await db.query("select set_config('request.jwt.claim.role','service_role',false)");
      await db.exec("set role service_role");
      for (const [role,cityId,facultyId] of [
        ["faculty_editor",null,"vut-fekt"],
        ["city_editor","brno",null],
        ["admin","brno",null],
        ["user",null,null],
      ] as const) {
        const changed=await db.query<{ set_profile_admin_role: { role:string;city_id:string|null;faculty_id:string|null } }>("select public.set_profile_admin_role($1,$2,$3,$4,$5,$6)",['71111111-1111-4111-8111-111111111113','71111111-1111-4111-8111-111111111114',role,cityId,facultyId,`Integrační změna role ${role}`]);
        expect(changed.rows[0].set_profile_admin_role).toMatchObject({role,city_id:cityId,faculty_id:facultyId});
      }
      expect((await db.query<{ count:number }>("select count(*)::int as count from auth.sessions where user_id='71111111-1111-4111-8111-111111111114'")).rows[0].count).toBe(0);
      expect((await db.query<{ count:number }>("select count(*)::int as count from public.admin_role_audit where target_id='71111111-1111-4111-8111-111111111114'")).rows[0].count).toBe(4);
      await expect(db.query("select public.set_profile_admin_role($1,$2,'faculty_editor',null,null,$3)",['71111111-1111-4111-8111-111111111113','71111111-1111-4111-8111-111111111114','Chybějící rozsah'])).rejects.toThrow(/invalid_role_scope/i);
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.role','',false)");

      await db.exec(`
        insert into public.place_submissions(id,author_id,city_id,name,category,address,latitude,longitude,location_confirmed_at,description,usefulness_reason,source_url,status,author_consent_at,photo_rights_confirmed_at,submitted_at)
        values ('75111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111114','brno','Integrační komunitní místo','coworking','Integrační 1, Brno',49.200001,16.600001,now(),'Veřejné místo vložené pro integrační test komunitního schvalování.','Ověřuje moderaci, RLS a zkušenosti studentů.','https://example.com/place','pending',now(),now(),now());
        insert into public.place_submission_history(submission_id,actor_id,action,snapshot)
        values ('75111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111114','submitted','{"test":true}');
        insert into public.places(id,city_id,name,category,description,address,latitude,longitude,website_url,status,is_demo,source_url,last_verified_at,verification_status,origin,community_submission_id,community_approved_by,community_approved_at)
        values ('75222222-2222-4222-8222-222222222222','brno','Integrační komunitní místo','coworking','Schválený veřejný popis.','Integrační 1, Brno',49.200001,16.600001,'https://example.com/place','approved',false,'https://example.com/place',now(),'verified','community','75111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111113',now());
        update public.place_submissions set status='approved',published_place_id='75222222-2222-4222-8222-222222222222',reviewed_at=now(),reviewed_by='71111111-1111-4111-8111-111111111113' where id='75111111-1111-4111-8111-111111111111';
        insert into public.place_comments(id,place_id,author_id,body) values
          ('75333333-3333-4333-8333-333333333331','75222222-2222-4222-8222-222222222222','71111111-1111-4111-8111-111111111111','První veřejná zkušenost bez kontaktů.'),
          ('75333333-3333-4333-8333-333333333332','75222222-2222-4222-8222-222222222222','71111111-1111-4111-8111-111111111112','Druhá nezávislá zkušenost ke stejnému místu.'),
          ('75333333-3333-4333-8333-333333333333','75222222-2222-4222-8222-222222222222','71111111-1111-4111-8111-111111111113','Třetí nezávislá zkušenost potvrzuje vlastnost.');
        insert into public.place_comment_traits(comment_id,trait) values
          ('75333333-3333-4333-8333-333333333331','good_wifi'),('75333333-3333-4333-8333-333333333332','good_wifi'),('75333333-3333-4333-8333-333333333333','good_wifi');
        insert into public.place_comment_helpful(comment_id,profile_id) values
          ('75333333-3333-4333-8333-333333333331','71111111-1111-4111-8111-111111111112'),('75333333-3333-4333-8333-333333333331','71111111-1111-4111-8111-111111111113');
        insert into public.place_comment_reports(comment_id,reporter_id,reason) values
          ('75333333-3333-4333-8333-333333333332','71111111-1111-4111-8111-111111111111','false_information'),
          ('75333333-3333-4333-8333-333333333332','71111111-1111-4111-8111-111111111113','spam'),
          ('75333333-3333-4333-8333-333333333332','71111111-1111-4111-8111-111111111114','other');
      `);
      expect((await db.query<{ origin:string }>("select origin from public.places where id='75222222-2222-4222-8222-222222222222'")).rows[0].origin).toBe("community");
      expect((await db.query<{ helpful_count:number }>("select helpful_count from public.place_comments where id='75333333-3333-4333-8333-333333333331'")).rows[0].helpful_count).toBe(2);
      expect((await db.query<{ status:string;report_count:number }>("select status,report_count from public.place_comments where id='75333333-3333-4333-8333-333333333332'")).rows[0]).toEqual({status:"hidden",report_count:3});

      await db.exec(`
        insert into public.community_events(id,author_id,city_id,title,category,starts_at,venue,description,is_free,duplicate_fingerprint,status)
        values ('94111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111114','brno','Trusted integration před přidělením','Studium','2032-09-20 18:00:00+02','Veřejná knihovna','Akce vložená před přidělením oprávnění musí čekat na kontrolu.',true,repeat('e',64),'published');
      `);
      expect((await db.query<{ status: string }>("select status from public.community_events where id='94111111-1111-4111-8111-111111111111'")).rows[0].status).toBe("pending");
      await db.query("select public.manage_trusted_event_publisher($1,'grant',$2,$3)", ['71111111-1111-4111-8111-111111111114','Ověřený zástupce studentského spolku','71111111-1111-4111-8111-111111111113']);
      expect((await db.query<{ status: string }>("select status from public.community_events where id='94111111-1111-4111-8111-111111111111'")).rows[0].status).toBe("pending");
      await db.exec(`
        insert into public.community_events(id,author_id,city_id,title,category,starts_at,venue,description,is_free,duplicate_fingerprint,status)
        values ('94111111-1111-4111-8111-111111111112','71111111-1111-4111-8111-111111111114','brno','Trusted integration po přidělení','Kultura','2032-09-21 18:00:00+02','Veřejný klub','Akce oprávněného profilu se musí zveřejnit okamžitě.',true,repeat('f',64),'pending');
      `);
      expect((await db.query<{ status: string }>("select status from public.community_events where id='94111111-1111-4111-8111-111111111112'")).rows[0].status).toBe("published");
      await db.query("select public.manage_trusted_event_publisher($1,'suspend',$2,$3)", ['71111111-1111-4111-8111-111111111114','Dočasná kontrola oprávnění','71111111-1111-4111-8111-111111111113']);
      expect((await db.query<{ is_trusted_event_publisher: boolean }>("select public.is_trusted_event_publisher('71111111-1111-4111-8111-111111111114')")).rows[0].is_trusted_event_publisher).toBe(false);
      await db.query("select public.manage_trusted_event_publisher($1,'reactivate',$2,$3)", ['71111111-1111-4111-8111-111111111114','Opětovné ověření vydavatele','71111111-1111-4111-8111-111111111113']);
      await db.query("select public.manage_trusted_event_publisher($1,'revoke',$2,$3)", ['71111111-1111-4111-8111-111111111114','Ukončení spolupráce s vydavatelem','71111111-1111-4111-8111-111111111113']);
      await db.exec(`
        insert into public.community_events(id,author_id,city_id,title,category,starts_at,venue,description,is_free,duplicate_fingerprint,status)
        values ('94111111-1111-4111-8111-111111111113','71111111-1111-4111-8111-111111111114','brno','Trusted integration po odebrání','Sport','2032-09-22 18:00:00+02','Veřejné hřiště','Akce po odebrání oprávnění musí znovu čekat na schválení.',true,repeat('1',64),'published');
      `);
      expect((await db.query<{ status: string }>("select status from public.community_events where id='94111111-1111-4111-8111-111111111113'")).rows[0].status).toBe("pending");
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.profile_permission_audit where profile_id='71111111-1111-4111-8111-111111111114'")).rows[0].count).toBe(4);
      expect((await db.query<{ role: string }>("select role from public.profiles where id='71111111-1111-4111-8111-111111111114'")).rows[0].role).toBe("user");
      expect((await db.query("update public.community_events set status='deleted',archived_at=now(),author_id=null where id='94111111-1111-4111-8111-111111111111' returning id")).rows).toHaveLength(1);
      await expect(db.query("select public.manage_trusted_event_publisher($1,'grant',$2,$1)", ['71111111-1111-4111-8111-111111111113','Zakázané přidělení sobě'])).rejects.toThrow(/cannot grant.*self/i);

      await db.exec(`
        insert into public.community_profiles(user_id,nickname,city_id,university_id,faculty_id) values
          ('71111111-1111-4111-8111-111111111111','Ada','brno','vut','vut-fekt'),
          ('71111111-1111-4111-8111-111111111112','Bětka','brno','muni','muni-fi'),
          ('71111111-1111-4111-8111-111111111113','Cyril','brno',null,null);
        insert into public.community_posts(id,author_id,author_nickname,city_id,university_id,faculty_id,category,body,duplicate_fingerprint) values
          ('a1111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111111','Ada','brno','vut','vut-fekt','Studium','Původní text otázky pro integrační ověření.',repeat('a',64)),
          ('a1111111-1111-4111-8111-111111111112','71111111-1111-4111-8111-111111111111','Ada','brno',null,null,'Technika','Obsah určený k automatickému skrytí po hlášeních.',repeat('b',64)),
          ('a1111111-1111-4111-8111-111111111113','71111111-1111-4111-8111-111111111112','Bětka','brno','muni','muni-fi','Doprava','Příspěvek určený k bezpečnému soft delete.',repeat('c',64));
        update public.community_posts set body='Upravený text vlastní otázky pro integrační ověření.' where id='a1111111-1111-4111-8111-111111111111';
        update public.community_posts set status='deleted',deleted_at=now() where id='a1111111-1111-4111-8111-111111111113';
        insert into public.community_comments(id,post_id,author_id,author_nickname,body) values
          ('b1111111-1111-4111-8111-111111111111','a1111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111112','Bětka','První užitečná odpověď.'),
          ('b1111111-1111-4111-8111-111111111112','a1111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111113','Cyril','Druhá užitečná odpověď.');
        update public.community_comments set is_best=true where id='b1111111-1111-4111-8111-111111111111';
        insert into public.community_reactions(user_id,target_type,target_id) values
          ('71111111-1111-4111-8111-111111111111','post','a1111111-1111-4111-8111-111111111111'),
          ('71111111-1111-4111-8111-111111111112','post','a1111111-1111-4111-8111-111111111111'),
          ('71111111-1111-4111-8111-111111111113','comment','b1111111-1111-4111-8111-111111111111');
        insert into public.community_reports(reporter_id,target_type,target_id,reason,city_id) values
          ('71111111-1111-4111-8111-111111111111','post','a1111111-1111-4111-8111-111111111112','spam','brno'),
          ('71111111-1111-4111-8111-111111111112','post','a1111111-1111-4111-8111-111111111112','fraud','brno'),
          ('71111111-1111-4111-8111-111111111113','post','a1111111-1111-4111-8111-111111111112','dangerous','brno');
      `);
      expect((await db.query<{ body: string; helpful_count: number; comment_count: number }>("select body,helpful_count,comment_count from public.community_posts where id='a1111111-1111-4111-8111-111111111111'")).rows[0]).toEqual({ body: "Upravený text vlastní otázky pro integrační ověření.", helpful_count: 2, comment_count: 2 });
      expect((await db.query<{ status: string; report_count: number }>("select status,report_count from public.community_posts where id='a1111111-1111-4111-8111-111111111112'")).rows[0]).toEqual({ status: "hidden", report_count: 3 });
      expect((await db.query<{ status: string; deleted_at: Date | null }>("select status,deleted_at from public.community_posts where id='a1111111-1111-4111-8111-111111111113'")).rows[0].status).toBe("deleted");
      expect((await db.query<{ is_best: boolean; helpful_count: number }>("select is_best,helpful_count from public.community_comments where id='b1111111-1111-4111-8111-111111111111'")).rows[0]).toEqual({ is_best: true, helpful_count: 1 });
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.community_moderation_history where action='auto_hidden' and target_id='a1111111-1111-4111-8111-111111111112'")).rows[0].count).toBe(1);
      await expect(db.exec("insert into public.community_reports(reporter_id,target_type,target_id,reason,city_id) values ('71111111-1111-4111-8111-111111111114','post','a1111111-1111-4111-8111-111111111199','spam','brno')")).rejects.toThrow(/report city does not match target/);

      const modes = await db.query<{ monitoring_mode: string; count: number }>("select monitoring_mode, count(*)::int as count from public.content_sources where source_type='academic_calendar' group by monitoring_mode order by monitoring_mode");
      expect(modes.rows).toEqual([
        { monitoring_mode: "automatic_publish", count: 19 },
        { monitoring_mode: "automatic_review", count: 72 },
      ]);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.content_sources where source_type='academic_calendar' and enabled")).rows[0].count).toBeGreaterThanOrEqual(85);
      expect((await db.query<{ count: number }>(`select count(*)::int as count
        from public.faculties f join public.university_cities uc on uc.university_id=f.university_id
        where f.is_active and uc.city_id in ('brno','praha','olomouc','ostrava')
          and not exists (select 1 from public.content_sources s where s.faculty_id=f.id and s.enabled and s.source_type='academic_calendar')`)).rows[0].count).toBe(0);
      await db.exec(`
        update public.content_sources set next_check_at=now()+interval '1 day',next_retry_at=null;
        update public.content_sources set sync_status='running',last_checked_at=now()-interval '1 hour',next_check_at=now()-interval '1 hour' where id='src-vut-fit';
        insert into public.source_sync_runs(id,source_id,city_id,status,started_at)
        values ('e0100000-0000-4000-8000-000000000001','src-vut-fit','brno','running',now()-interval '1 hour');
      `);
      await db.query("select set_config('request.jwt.claim.role','service_role',false)");
      await db.exec("set role service_role");
      expect((await db.query<{ source_id: string }>("select source_id from public.claim_due_content_sources(1)")).rows).toEqual([{ source_id: "src-vut-fit" }]);
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.role','',false)");
      expect((await db.query<{ status: string }>("select status from public.source_sync_runs where id='e0100000-0000-4000-8000-000000000001'")).rows[0].status).toBe("failed");
      await db.exec("update public.content_sources set sync_status='idle',next_check_at=now()+interval '1 day' where id='src-vut-fit'");

      await db.query("select set_config('request.jwt.claim.role','service_role',false)");
      await db.exec("set role service_role");
      await db.exec(`
        insert into public.academic_calendar_ai_runs(id,city_id,trigger_type,status)
        values ('e1111111-1111-4111-8111-111111111111','brno','manual','running');
        insert into public.academic_calendar_ai_findings(id,run_id,city_id,source_id,faculty_id,academic_year,difference,source_url,fingerprint,status)
        values ('e2111111-1111-4111-8111-111111111111','e1111111-1111-4111-8111-111111111111','brno','src-mendelu-pef','mendelu-pef','2026/2027','Rozdíl pouze k ruční kontrole','https://pef.mendelu.cz/',repeat('a',64),'needs_review');
      `);
      await expect(db.exec("insert into public.academic_calendar_ai_findings(run_id,city_id,difference,source_url,fingerprint) values ('e1111111-1111-4111-8111-111111111111','brno','Duplicitní nález','https://pef.mendelu.cz/',repeat('a',64))")).rejects.toThrow(/unique/i);
      await expect(db.exec("insert into public.academic_calendar_ai_runs(city_id,trigger_type,status) values ('brno','manual','running')")).rejects.toThrow(/unique/i);
      await db.exec("update public.academic_calendar_ai_findings set status='confirmed_correct',resolution_note='Ručně ověřeno',resolved_by='71111111-1111-4111-8111-111111111113' where id='e2111111-1111-4111-8111-111111111111'");
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.academic_calendar_ai_finding_audit where finding_id='e2111111-1111-4111-8111-111111111111' and old_status='needs_review' and new_status='confirmed_correct'")).rows[0].count).toBe(1);
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.role','',false)");

      for (const editorId of ["71111111-1111-4111-8111-111111111111", "71111111-1111-4111-8111-111111111112", "71111111-1111-4111-8111-111111111114"]) {
        await db.query("select set_config('request.jwt.claim.sub',$1,false)", [editorId]);
        await db.exec("set role authenticated");
        expect((await db.query("select id from public.academic_calendar_ai_runs")).rows).toHaveLength(0);
        expect((await db.query("select id from public.academic_calendar_ai_findings")).rows).toHaveLength(0);
        await expect(db.query("update public.academic_calendar_ai_findings set status='rejected' where id='e2111111-1111-4111-8111-111111111111'")).rejects.toThrow();
        await db.exec("reset role");
      }
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", ["71111111-1111-4111-8111-111111111113"]);
      await db.exec("set role authenticated");
      expect((await db.query("select id from public.academic_calendar_ai_runs")).rows).toHaveLength(1);
      expect((await db.query("select id from public.academic_calendar_ai_findings")).rows).toHaveLength(1);
      await expect(db.query("update public.academic_calendar_ai_findings set status='rejected' where id='e2111111-1111-4111-8111-111111111111'")).rejects.toThrow();
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.sub','',false)");

      const pef = contentSources.find((item) => item.id === "src-mendelu-pef")!;
      const pefResult = await parseHtml({ source: pef, body: await readFile("tests/fixtures/mendelu-pef.html"), contentType: "text/html", checkedAt: "2026-08-02T10:00:00Z" });
      const pefPartition = partitionEventsForMonitoring(pef.monitoringMode, pefResult.events);
      expect(pefPartition.publishable).toHaveLength(6); expect(pefPartition.review).toHaveLength(0);
      const published = pefPartition.publishable[0];
      await db.query(`insert into public.academic_events (id,external_id,title,description,category,school,faculty,starts_at,ends_at,all_day,timezone,academic_year,source_id,source_name,source_url,source_hash,confidence,last_verified_at,verification_status,status,is_demo,scope_type,university_id,faculty_id) values ('61111111-1111-4111-8111-111111111111',$1,$2,$3,$4,'MENDELU','PEF',$5,$6,$7,'Europe/Prague',$8,$9,'Fixture PEF',$10,$11,$12,$13,'verified','approved',false,'faculty','mendelu','mendelu-pef')`, [published.externalId, `Integration approved · ${published.title}`, published.description, categoryCode[published.category as keyof typeof categoryCode], published.startAt, published.endAt, published.allDay, published.academicYear, published.sourceId, published.sourceUrl, published.sourceHash, published.confidence, published.lastVerifiedAt]);
      await db.query(`insert into public.academic_events (id,title,description,category,school,faculty,starts_at,all_day,timezone,academic_year,source_name,source_url,confidence,last_verified_at,verification_status,status,is_demo,scope_type,university_id,faculty_id) values ('61111111-1111-4111-8111-111111111112','Integration pending','Nesmí být veřejná','teaching','MENDELU','PEF','2026-09-21 00:00:00+02',true,'Europe/Prague','2026/2027','Fixture','https://pef.mendelu.cz/',0.7,'2026-08-02','needs_review','pending',false,'faculty','mendelu','mendelu-pef')`);
      await db.exec(`
        insert into public.academic_events (id,title,description,category,school,faculty,starts_at,all_day,timezone,academic_year,source_name,source_url,confidence,last_verified_at,verification_status,status,is_demo,scope_type,university_id,faculty_id)
        values
          ('61111111-1111-4111-8111-111111111113','RLS FEKT','Rozsah fakultního editora','teaching','VUT','FEKT','2026-09-14 00:00:00+02',true,'Europe/Prague','2026/2027','Fixture','https://www.fekt.vut.cz/',0.8,'2026-08-02','needs_review','pending',false,'faculty','vut','vut-fekt'),
          ('61111111-1111-4111-8111-111111111114','RLS FIT','Cizí fakulta','teaching','VUT','FIT','2026-09-14 00:00:00+02',true,'Europe/Prague','2026/2027','Fixture','https://www.fit.vut.cz/',0.8,'2026-08-02','needs_review','pending',false,'faculty','vut','vut-fit');
        insert into public.service_requests(id,city_id,name,email,service_type,description,preferred_date,consent_at,status)
        values ('81111111-1111-4111-8111-111111111111','brno','RLS Student','rls@example.cz','backup','Neveřejná testovací poptávka pro ověření RLS.','2026-08-10',now(),'new');
        insert into public.buddy_posts(id,owner_id,city_id,activity_type,title,approximate_location,starts_at,description,max_participants,status,moderation_status,expires_at)
        values ('91111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111111','brno','study','Společné učení','Veřejná knihovna','2030-09-14 18:00:00+02','Bezpečný veřejný popis integračního setkání bez kontaktů.',2,'active','approved','2030-09-15 06:00:00+02');
        insert into public.buddy_join_requests(id,post_id,requester_id,message,status) values
          ('92111111-1111-4111-8111-111111111111','91111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111112','První žádost','pending'),
          ('92111111-1111-4111-8111-111111111112','91111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111113','Druhá žádost','pending');
        update public.buddy_join_requests set status='accepted' where id='92111111-1111-4111-8111-111111111111';
        insert into public.community_events(id,city_id,title,category,starts_at,venue,description,is_free,duplicate_fingerprint,status,source_type,organizer,source_url,source_external_id,last_verified_at)
        values
          ('93111111-1111-4111-8111-111111111111','brno','Veřejná studentská akce','Studium','2030-09-20 18:00:00+02','Veřejná knihovna','Bezpečný veřejný popis komunitní studentské akce.',true,repeat('b',64),'published','external','Veřejná knihovna','https://example.com/events/1','external-1',now()),
          ('93111111-1111-4111-8111-111111111112','brno','Ukončená studentská akce','Kultura','2020-09-20 18:00:00+02','Centrum Brna','Bezpečný popis již ukončené komunitní akce.',true,repeat('d',64),'published','external','Veřejný pořadatel','https://example.com/events/2','external-2',now());
        insert into public.content_reports(target_type,target_id,reporter_session_hash,reason,city_id) values
          ('community_event','93111111-1111-4111-8111-111111111111',repeat('1',64),'spam','brno'),
          ('community_event','93111111-1111-4111-8111-111111111111',repeat('2',64),'spam','brno'),
          ('community_event','93111111-1111-4111-8111-111111111111',repeat('3',64),'spam','brno');
        update public.academic_events
          set description = description || ' · výchozí audit historie'
          where id in ('61111111-1111-4111-8111-111111111113','61111111-1111-4111-8111-111111111114');
        insert into public.anonymous_installations(id,token_hash,city_id,university_id,faculty_id,study_year) values
          ('a2111111-1111-4111-8111-111111111111',repeat('d',64),'brno','vut','vut-fekt',2),
          ('a2111111-1111-4111-8111-111111111112',repeat('e',64),'brno','vut','vut-fit',2);
        insert into public.saved_items(installation_id,target_type,target_id,is_favorite,is_watched,event_starts_at) values
          ('a2111111-1111-4111-8111-111111111111','academic_event','61111111-1111-4111-8111-111111111113',true,true,'2026-09-14 00:00:00+02'),
          ('a2111111-1111-4111-8111-111111111112','academic_event','61111111-1111-4111-8111-111111111114',true,false,'2026-09-14 00:00:00+02');
        insert into public.place_live_reports(place_id,installation_id,status,report_window)
          select id,'a2111111-1111-4111-8111-111111111111','many_seats',date_trunc('hour',now())
          from public.places where city_id='brno' order by id limit 1;
        update public.anonymous_installations set muted_categories=array['teaching'] where id='a2111111-1111-4111-8111-111111111111';
        update public.academic_events set description=description || ' · změna zůstává v interním centru' where id='61111111-1111-4111-8111-111111111113';
      `);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.internal_notifications where installation_id='a2111111-1111-4111-8111-111111111111' and kind='academic_change'")).rows[0].count).toBe(1);
      const eventId = "93111111-1111-4111-8111-111111111113";
      await db.exec(`
        insert into public.community_events(id,city_id,title,category,starts_at,venue,description,is_free,duplicate_fingerprint,status,source_type,organizer,source_url,source_external_id,last_verified_at)
        values ('93111111-1111-4111-8111-111111111113','brno','Přihlášení na akci','Studium',now() + interval '1 day',
          'Veřejná knihovna','Veřejný popis akce pro test počítání zájmu.',true,repeat('9',64),'published',
          'external','Veřejná knihovna','https://example.com/events/interest','external-interest',now());
      `);
      const otherInstallation = "a2111111-1111-4111-8111-111111111112";
      const firstInstallation = "a2111111-1111-4111-8111-111111111111";
      const vote = async (target: string, installation: string, interested: boolean) =>
        (await db.query("select * from public.set_community_event_interest($1, $2, $3)", [target, installation, interested])).rows;
      await db.exec("set role service_role");
      try {
        expect(await vote(eventId, firstInstallation, true)).toEqual([{ interested: true, count: 1, growth: 1 }]);
        expect(await vote(eventId, firstInstallation, true)).toEqual([{ interested: true, count: 1, growth: 1 }]);
        expect(await vote(eventId, otherInstallation, true)).toEqual([{ interested: true, count: 2, growth: 2 }]);
        expect(await vote(eventId, firstInstallation, false)).toEqual([{ interested: false, count: 1, growth: 1 }]);
        expect(await vote("93111111-1111-4111-8111-111111111112", firstInstallation, true)).toEqual([]);
      } finally { await db.exec("reset role"); }
      expect((await db.query("select interest_count, interest_last_24h from public.community_events where id=$1", [eventId])).rows)
        .toEqual([{ interest_count: 1, interest_last_24h: 1 }]);
      await db.exec("set role anon");
      try { await expect(vote(eventId, firstInstallation, true)).rejects.toThrow(/permission denied/); }
      finally { await db.exec("reset role"); }
      const immediatelyPublished = await db.query<{ moderation_status: string }>("insert into public.buddy_posts(id,owner_id,city_id,activity_type,title,approximate_location,starts_at,description,max_participants,status,expires_at) values ('91111111-1111-4111-8111-111111111112','71111111-1111-4111-8111-111111111111','brno','study','Společné učení','Testovací knihovna','2030-10-14 18:00:00+02','Příspěvek se po ověření e-mailu zveřejní bez čekání na administrátora.',3,'active','2030-10-15 06:00:00+02') returning moderation_status");
      expect(immediatelyPublished.rows[0].moderation_status).toBe("approved");
      await db.exec("insert into public.content_reports(target_type,target_id,reporter_session_hash,reason,city_id) values ('buddy_post','91111111-1111-4111-8111-111111111112',repeat('4',64),'spam','brno'),('buddy_post','91111111-1111-4111-8111-111111111112',repeat('5',64),'spam','brno'),('buddy_post','91111111-1111-4111-8111-111111111112',repeat('6',64),'spam','brno')");
      expect((await db.query<{ moderation_status: string; report_count: number }>("select moderation_status,report_count from public.buddy_posts where id='91111111-1111-4111-8111-111111111112'")).rows[0]).toEqual({ moderation_status: "hidden", report_count: 3 });
      await expect(db.exec("update public.buddy_join_requests set status='accepted' where id='92111111-1111-4111-8111-111111111112'")).rejects.toThrow(/capacity/i);
      expect((await db.query<{ status: string; report_count: number }>("select status,report_count from public.community_events where id='93111111-1111-4111-8111-111111111111'")).rows[0]).toEqual({ status: "hidden", report_count: 3 });
      expect((await db.query<{ archive_expired_community_events: number }>("select public.archive_expired_community_events()")).rows[0].archive_expired_community_events).toBeGreaterThanOrEqual(1);

      const vetuni = contentSources.find((item) => item.id === "src-vetuni-fvl")!;
      const pdfResult = await parsePdf({ source: { ...vetuni, format: "pdf", parserKey: "pdf-review", sourceUrl: "https://www.vetuni.cz/files/fixture.pdf" }, body: await readFile("tests/fixtures/calendar-text.pdf"), contentType: "application/pdf", checkedAt: "2026-08-02T10:00:00Z" });
      const pdfPartition = partitionEventsForMonitoring(vetuni.monitoringMode, pdfResult.events);
      expect(pdfPartition.publishable).toHaveLength(2); expect(pdfPartition.review).toHaveLength(0);
      const run = await db.query<{ id: string }>("insert into public.source_sync_runs(source_id,status,finished_at,discovered_count,published_count,review_count) values ('src-vetuni-fvl','review',now(),2,0,2) returning id");
      const firstQueue = await db.query<{ id: string }>("select public.enqueue_source_review('src-vetuni-fvl',$1,$2::jsonb,'low_confidence',$3,0.7,$4,null,repeat('a',64),'academic-source-v2') as id", [run.rows[0].id, JSON.stringify({ events: pdfResult.events, warnings: [] }), pdfResult.sourceText, pdfResult.documentTitle]);
      const secondQueue = await db.query<{ id: string }>("select public.enqueue_source_review('src-vetuni-fvl',$1,$2::jsonb,'source_conflict',$3,0.8,$4,null,repeat('b',64),'academic-source-v2') as id", [run.rows[0].id, JSON.stringify({ events: pdfResult.events, warnings: ["konflikt"] }), pdfResult.sourceText, pdfResult.documentTitle]);
      const sameQueue = await db.query<{ id: string }>("select public.enqueue_source_review('src-vetuni-fvl',$1,$2::jsonb,'source_conflict',$3,0.8,$4,null,repeat('b',64),'academic-source-v2') as id", [run.rows[0].id, JSON.stringify({ events: pdfResult.events, warnings: ["konflikt"] }), pdfResult.sourceText, pdfResult.documentTitle]);
      expect(firstQueue.rows[0].id).not.toBe(secondQueue.rows[0].id);
      expect(sameQueue.rows[0].id).toBe(secondQueue.rows[0].id);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.source_review_queue where source_id='src-vetuni-fvl' and status='pending'")).rows[0].count).toBe(1);
      expect((await db.query<{ count: number }>("select count(*)::int as count from public.source_review_queue where source_id='src-vetuni-fvl' and status='superseded'")).rows[0].count).toBe(1);

      await db.exec(`
        insert into public.marketplace_listings(id,seller_id,city_id,listing_type,category,title,short_description,description,price_mode,price_amount,price_scope,university_id,faculty_id,semester,material_format,item_condition,handoff_method,handoff_location,public_alias,seller_email,seller_email_hash,request_fingerprint,duplicate_fingerprint,copyright_confirmed,privacy_consent_at,status,email_verified_at,published_at,expires_at)
        values
          ('c1111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111114','brno','offer','textbook','Integrační učebnice','Zachovalá fyzická učebnice.','Zachovalá fyzická učebnice určená k bezpečnému integračnímu testu.','fixed',250,'item','vut','vut-fekt','winter','printed','used','in_person','Technická','Student', 'seller@example.cz',repeat('a',64),repeat('b',24),repeat('d',64),true,now(),'active',now(),now(),now()+interval '30 days'),
          ('c1111111-1111-4111-8111-111111111112','71111111-1111-4111-8111-111111111114','brno','wanted','other','Expirovaná poptávka','Poptávka určená k expiraci.','Poptávka určená pouze k ověření databázové automatické expirace.','negotiable',null,'item',null,null,'not_applicable','printed','used','shipping',null,'Student', 'expired@example.cz',repeat('e',64),repeat('f',24),repeat('2',64),true,now(),'sold',now(),now(),now()-interval '1 hour');
        insert into public.marketplace_messages(listing_id,buyer_id,buyer_email,message,consent_at,request_fingerprint)
          values ('c1111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111112','buyer@example.cz','Soukromá zpráva zájemce nesmí být dostupná přes přímé RLS čtení.',now(),repeat('3',24));
        insert into public.marketplace_reports(listing_id,reporter_hash,reason) values
          ('c1111111-1111-4111-8111-111111111111',repeat('4',24),'copyright'),
          ('c1111111-1111-4111-8111-111111111111',repeat('5',24),'academic_integrity'),
          ('c1111111-1111-4111-8111-111111111111',repeat('6',24),'fraud');
      `);
      expect((await db.query<{ status: string; report_count: number }>("select status,report_count from public.marketplace_listings where id='c1111111-1111-4111-8111-111111111111'")).rows[0]).toEqual({ status: "hidden", report_count: 3 });
      expect((await db.query<{ expire_marketplace_listings: number }>("select public.expire_marketplace_listings()")).rows[0].expire_marketplace_listings).toBe(1);
      expect((await db.query<{ status: string }>("select status from public.marketplace_listings where id='c1111111-1111-4111-8111-111111111112'")).rows[0].status).toBe("expired");
      expect((await db.query<{ previous_status: string; new_status: string }>("select previous_status,new_status from public.marketplace_history where listing_id='c1111111-1111-4111-8111-111111111112' and event_type='expired'")).rows[0]).toEqual({ previous_status: "sold", new_status: "expired" });
      for (let attempt = 1; attempt <= 3; attempt += 1) expect((await db.query<{ consume_marketplace_rate_limit: boolean }>("select public.consume_marketplace_rate_limit(repeat('7',24),'create',3,3600)")).rows[0].consume_marketplace_rate_limit).toBe(true);
      expect((await db.query<{ consume_marketplace_rate_limit: boolean }>("select public.consume_marketplace_rate_limit(repeat('7',24),'create',3,3600)")).rows[0].consume_marketplace_rate_limit).toBe(false);
      expect((await db.query<{ consume_marketplace_rate_limit: boolean }>("select public.consume_marketplace_rate_limit(repeat('8',24),'create',3,3600)")).rows[0].consume_marketplace_rate_limit).toBe(true);

      await db.exec("update public.profiles set username='chat_target',display_name='Chat Target',community_rules_accepted_at=now(),account_status='active',allow_chat_requests=true where id='71111111-1111-4111-8111-111111111111'");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", ["71111111-1111-4111-8111-111111111114"]); await db.exec("set role authenticated");
      // RPC parameters are untrusted: callers cannot weaken the persisted quota.
      expect((await db.query<{ allowed:boolean }>("select public.consume_chat_rate_limit('message',2147483647,1) as allowed")).rows[0].allowed).toBe(false);
      expect((await db.query<{ allowed:boolean }>("select public.consume_chat_rate_limit('report',null,null) as allowed")).rows[0].allowed).toBe(false);
      await expect(db.query("select public.chat_profiles_blocked($1,$2)", ["71111111-1111-4111-8111-111111111111", "71111111-1111-4111-8111-111111111112"])).rejects.toThrow(/permission denied/i);
      const chatRequest = await db.query<{ start_chat_request: string }>("select public.start_chat_request($1::uuid,'buddy_post',$2::uuid,$3,$4::uuid)", ["71111111-1111-4111-8111-111111111111", "91111111-1111-4111-8111-111111111111", "Ahoj, ozývám se kvůli společnému učení.", "d1111111-1111-4111-8111-111111111111"]);
      const chatId = chatRequest.rows[0].start_chat_request;
      await expect(db.query("select public.send_chat_message($1::uuid,$2,$3::uuid)", [chatId, "Druhá zpráva před přijetím nesmí projít.", "d1111111-1111-4111-8111-111111111112"])).rejects.toThrow(/one_message_only/i);
      expect((await db.query("select id from public.chat_conversations where id=$1", [chatId])).rows).toHaveLength(1);
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", ["71111111-1111-4111-8111-111111111111"]); await db.exec("set role authenticated");
      await db.query("select public.send_chat_message($1::uuid,$2,$3::uuid)", [chatId, "Ahoj, odpovědí žádost přijímám.", "d1111111-1111-4111-8111-111111111113"]);
      expect((await db.query<{ status: string }>("select status from public.chat_conversations where id=$1", [chatId])).rows[0].status).toBe("active");
      await db.exec("reset role; select set_config('request.jwt.claim.role','service_role',false); update public.profiles set is_blocked=true where id='71111111-1111-4111-8111-111111111114'; select set_config('request.jwt.claim.role','',false); set role authenticated");
      await expect(db.query("select public.send_chat_message($1,$2,$3)", [chatId, "Recipient is blocked even with an active status", "d1111111-1111-4111-8111-111111111119"])).rejects.toThrow(/recipient_unavailable/);
      await db.exec("reset role; select set_config('request.jwt.claim.role','service_role',false); update public.profiles set is_blocked=false where id='71111111-1111-4111-8111-111111111114'; select set_config('request.jwt.claim.role','',false); set role authenticated");
      await db.exec("insert into public.profile_blocks(blocker_id,blocked_id) values ('71111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111114')");
      expect((await db.query<{ status: string }>("select status from public.chat_conversations where id=$1", [chatId])).rows[0].status).toBe("restricted");
      await expect(db.query("select public.send_chat_message($1::uuid,$2,$3::uuid)", [chatId, "Blokovaná zpráva nesmí projít.", "d1111111-1111-4111-8111-111111111114"])).rejects.toThrow(/blocked/i);
      await db.exec("delete from public.profile_blocks where blocker_id='71111111-1111-4111-8111-111111111111' and blocked_id='71111111-1111-4111-8111-111111111114'; reset role");
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", ["71111111-1111-4111-8111-111111111112"]); await db.exec("set role authenticated");
      expect((await db.query("select id from public.chat_conversations where id=$1", [chatId])).rows).toHaveLength(0);
      expect((await db.query("select id from public.chat_messages where conversation_id=$1", [chatId])).rows).toHaveLength(0);
      await db.exec("reset role");

      // Bydlení: oddělený model, idempotentní expirace, deduplikace, hlášení,
      // chatový kontext a ochrana proti přímým klientským zápisům.
      await db.query("select set_config('request.jwt.claim.role','service_role',false)");
      await db.exec("set role service_role");
      await db.exec(`
        update public.profiles set username='housing_author',display_name='Housing Author',community_rules_accepted_at=now(),account_status='active',is_blocked=false,allow_chat_requests=true
          where id='71111111-1111-4111-8111-111111111111';
        insert into public.housing_listings(id,author_id,city_id,listing_type,category,title,locality,available_from,stay_length,short_description,description,price_monthly,utilities_included,available_spots,current_occupants,furnished,features,wanted_person_count,duplicate_fingerprint,status,published_at,expires_at)
        values
          ('b4111111-1111-4111-8111-111111111111','71111111-1111-4111-8111-111111111111','brno','offer','private_room','Integrační pokoj v Brně','Královo Pole','2032-10-01','6_12_months','Veřejný bezpečný popis integrační nabídky.','Integrační nabídka ověřuje bydlení, RLS, hlášení a chat bez přesné adresy nebo kontaktu.',7500,true,1,2,true,array['internet'],null,repeat('a',64),'active',now(),now()+interval '30 days'),
          ('b4111111-1111-4111-8111-111111111112','71111111-1111-4111-8111-111111111114','brno','wanted','apartment','Integrační poptávka po bytě','Bohunice','2032-09-20','over_year','Veřejný bezpečný popis integrační poptávky.','Integrační poptávka ověřuje automatickou expiraci bez opětovného zveřejnění starého obsahu.',11000,true,null,null,null,'{}',1,repeat('b',64),'active',now()-interval '40 days',now()-interval '1 day');
      `);
      expect((await db.query<{ expire_housing_listings:number }>("select public.expire_housing_listings()")).rows[0].expire_housing_listings).toBe(1);
      expect((await db.query<{ expire_housing_listings:number }>("select public.expire_housing_listings()")).rows[0].expire_housing_listings).toBe(0);
      expect((await db.query<{ status:string }>("select status from public.housing_listings where id='b4111111-1111-4111-8111-111111111112'")).rows[0].status).toBe("expired");
      await expect(db.exec(`insert into public.housing_listings(author_id,city_id,listing_type,category,title,locality,available_from,stay_length,short_description,description,price_monthly,utilities_included,available_spots,duplicate_fingerprint,status,published_at) values ('71111111-1111-4111-8111-111111111111','brno','offer','private_room','Duplicitní pokoj','Žabovřesky','2032-10-01','agreement','Dostatečně dlouhý stručný text duplikátu.','Dostatečně dlouhý detailní text duplicitní nabídky studentského bydlení v Brně.',8000,true,1,repeat('a',64),'active',now())`)).rejects.toThrow();
      expect((await db.query<{ consume_housing_rate_limit:boolean }>("select public.consume_housing_rate_limit($1,'report',2,3600)",["abcdefabcdefabcdefabcdef"])).rows[0].consume_housing_rate_limit).toBe(true);
      expect((await db.query<{ consume_housing_rate_limit:boolean }>("select public.consume_housing_rate_limit($1,'report',2,3600)",["abcdefabcdefabcdefabcdef"])).rows[0].consume_housing_rate_limit).toBe(true);
      expect((await db.query<{ consume_housing_rate_limit:boolean }>("select public.consume_housing_rate_limit($1,'report',2,3600)",["abcdefabcdefabcdefabcdef"])).rows[0].consume_housing_rate_limit).toBe(false);
      await db.exec(`
        insert into public.housing_listings(id,author_id,city_id,listing_type,category,title,locality,available_from,stay_length,short_description,description,price_monthly,utilities_included,wanted_person_count,duplicate_fingerprint,status)
        values
          ('b4111111-1111-4111-8111-111111111113','71111111-1111-4111-8111-111111111111','brno','wanted','private_room','Bezpečná starší poptávka','Žabovřesky','2032-10-01','agreement','Bezpečný text starší čekající poptávky po bydlení.','Bezpečná starší poptávka bez kontaktu, přesné adresy, odkazů a rizikových požadavků.',9000,true,1,repeat('d',64),'pending_review'),
          ('b4111111-1111-4111-8111-111111111114','71111111-1111-4111-8111-111111111111','brno','wanted','private_room','Riziková starší poptávka','Žabovřesky','2032-10-01','agreement','Starší čekající poptávka obsahuje veřejný odkaz.','Další údaje jsou na https://example.cz a proto položka musí zůstat v ruční kontrole.',9000,true,1,repeat('e',64),'pending_review');
      `);
      expect((await db.query<{ reassess_pending_housing_listings:number }>("select public.reassess_pending_housing_listings()")).rows[0].reassess_pending_housing_listings).toBe(1);
      expect((await db.query<{ reassess_pending_housing_listings:number }>("select public.reassess_pending_housing_listings()")).rows[0].reassess_pending_housing_listings).toBe(0);
      expect((await db.query<{status:string;publication_mode:string}>("select status,publication_mode from public.housing_listings where id='b4111111-1111-4111-8111-111111111113'")).rows[0]).toEqual({status:"active",publication_mode:"automatic"});
      expect((await db.query<{status:string}>("select status from public.housing_listings where id='b4111111-1111-4111-8111-111111111114'")).rows[0].status).toBe("pending_review");
      await db.exec("delete from public.housing_history where listing_id in ('b4111111-1111-4111-8111-111111111113','b4111111-1111-4111-8111-111111111114'); delete from public.housing_listings where id in ('b4111111-1111-4111-8111-111111111113','b4111111-1111-4111-8111-111111111114');");
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.role','',false)");

      await db.query("select set_config('request.jwt.claim.sub',$1,false)", ["71111111-1111-4111-8111-111111111114"]); await db.exec("set role authenticated");
      const housingChat=await db.query<{ start_chat_request:string }>("select public.start_chat_request($1,'housing_listing',$2,$3,$4)",['71111111-1111-4111-8111-111111111111','b4111111-1111-4111-8111-111111111111','Mám zájem o prohlídku tohoto pokoje.','b4222222-2222-4222-8222-222222222222']);
      expect((await db.query("select id from public.chat_conversations where id=$1 and context_type='housing_listing'",[housingChat.rows[0].start_chat_request])).rows).toHaveLength(1);
      expect((await db.query("select id from public.chat_conversations where id=public.start_chat_request($1,'housing_listing',$2,$3,$4)",['71111111-1111-4111-8111-111111111111','b4111111-1111-4111-8111-111111111111','Opakovaný pokus vrátí stejnou konverzaci.','b4222222-2222-4222-8222-222222222223'])).rows).toHaveLength(1);
      await expect(db.exec("update public.housing_listings set author_id='71111111-1111-4111-8111-111111111114' where id='b4111111-1111-4111-8111-111111111111'")).rejects.toThrow();
      await expect(db.exec(`insert into public.housing_listings(author_id,city_id,listing_type,category,title,locality,available_from,stay_length,short_description,description,price_monthly,utilities_included,available_spots,duplicate_fingerprint,status,published_at) values ('71111111-1111-4111-8111-111111111114','brno','offer','private_room','Přímý klientský zápis','Brno','2032-10-01','agreement','Přímý zápis nesmí projít přes RLS klienta.','Přímý zápis do bydlení musí odmítnout databázová oprávnění a RLS ochrana.',8000,true,1,repeat('c',64),'active',now())`)).rejects.toThrow();
      await db.exec("reset role");
      await db.query("select set_config('request.jwt.claim.sub','',false)");

      await db.exec(`
        insert into public.buddy_posts(id,owner_id,city_id,activity_type,title,approximate_location,starts_at,description,max_participants,status,moderation_status,expires_at)
        values ('b4999999-9999-4999-8999-999999999991','71111111-1111-4111-8111-111111111111','olomouc','study','Neveřejné setkání v Olomouci','Neveřejná Olomouc',now()+interval '3 days','Draft město nesmí tento aktivní příspěvek zveřejnit.',3,'active','approved',now()+interval '4 days');
        insert into public.community_posts(id,author_id,author_nickname,city_id,category,body,status,duplicate_fingerprint)
        values ('b4999999-9999-4999-8999-999999999992','71111111-1111-4111-8111-111111111111','Housing Author','olomouc','Ostatní','Draft město nesmí tento aktivní komunitní příspěvek zveřejnit.','active',repeat('9',64));
        insert into public.housing_listings(id,author_id,city_id,listing_type,category,title,locality,available_from,stay_length,short_description,description,price_monthly,utilities_included,available_spots,duplicate_fingerprint,status,published_at,expires_at)
        values ('b4999999-9999-4999-8999-999999999993','71111111-1111-4111-8111-111111111111','olomouc','offer','private_room','Neveřejný pokoj v Olomouci','Olomouc','2032-10-01','agreement','Draft město nesmí tuto nabídku zveřejnit.','Tento integrační záznam ověřuje, že veřejná RLS politika izoluje obsah nepublikovaného města.',8000,true,1,repeat('8',64),'active',now(),now()+interval '30 days');
      `);

      await db.exec("set role anon");
      const publicEvents = await db.query<{ title: string }>("select title from public.academic_events where title like 'Integration %' order by title");
      expect(publicEvents.rows.map((row) => row.title)).toEqual([expect.stringMatching(/^Integration approved/)]);
      await expect(db.query("select * from public.service_requests")).rejects.toThrow();
      await expect(db.query("select * from public.content_sources")).rejects.toThrow();
      await expect(db.query("select * from public.community_events")).rejects.toThrow();
      await expect(db.query("select * from public.anonymous_installations")).rejects.toThrow();
      await expect(db.query("select * from public.saved_items")).rejects.toThrow();
      await expect(db.query("select * from public.push_subscriptions")).rejects.toThrow();
      await expect(db.query("select * from public.place_live_reports")).rejects.toThrow();
      await expect(db.query("select * from public.academic_event_changes")).rejects.toThrow();
      await expect(db.query("select * from public.marketplace_listings")).rejects.toThrow();
      await expect(db.query("select * from public.marketplace_messages")).rejects.toThrow();
      await expect(db.query("select * from public.marketplace_reports")).rejects.toThrow();
      await expect(db.query("select * from public.housing_listings")).rejects.toThrow();
      await expect(db.query("select moderation_note from public.housing_listings")).rejects.toThrow();
      expect((await db.query<{title:string}>("select title from public.housing_listings order by title")).rows).toHaveLength(2);
      await expect(db.query("select * from public.profile_permissions")).rejects.toThrow();
      await expect(db.query("select * from public.profile_permission_audit")).rejects.toThrow();
      expect((await db.query<{origin:string}>("select origin from public.places where id='75222222-2222-4222-8222-222222222222'")).rows).toEqual([{origin:"community"}]);
      expect((await db.query<{body:string}>("select body from public.place_comments where place_id='75222222-2222-4222-8222-222222222222' order by created_at,id")).rows).toHaveLength(2);
      await expect(db.query("select author_id from public.place_comments")).rejects.toThrow();
      await expect(db.query("select * from public.place_submissions")).rejects.toThrow();
      expect((await db.query<{ approximate_location: string }>("select approximate_location from public.buddy_posts")).rows).toHaveLength(2);
      expect((await db.query<{ body: string }>("select body from public.community_posts order by created_at,id")).rows).toHaveLength(2);
      expect((await db.query("select id from public.buddy_posts where city_id='olomouc'")).rows).toHaveLength(1);
      expect((await db.query("select id from public.community_posts where city_id='olomouc'")).rows).toHaveLength(1);
      expect((await db.query("select title from public.housing_listings where city_id='olomouc'")).rows).toHaveLength(1);
      await expect(db.query("select author_id from public.community_posts")).rejects.toThrow();
      await expect(db.query("insert into public.page_views(path,city_id) values ('/obchazeni-souhlasu','brno')")).rejects.toThrow();
      await db.exec("reset role");

      await db.query("select set_config('request.jwt.claim.sub',$1,false)", ["71111111-1111-4111-8111-111111111111"]); await db.exec("set role authenticated");
      await expect(db.query("select seller_email from public.marketplace_listings")).rejects.toThrow();
      await expect(db.query("select buyer_email from public.marketplace_messages")).rejects.toThrow();
      expect((await db.query<{ title: string }>("select title from public.academic_events where title like 'RLS %' order by title")).rows.map((row) => row.title)).toEqual(["RLS FEKT"]);
      expect((await db.query("update public.academic_events set description='Upraveno FEKT' where title='RLS FEKT' returning id")).rows).toHaveLength(1);
      expect((await db.query("update public.academic_events set description='Zakázáno' where title='RLS FIT' returning id")).rows).toHaveLength(0);
      expect((await db.query("select distinct academic_event_id from public.academic_event_changes")).rows).toHaveLength(1);
      expect((await db.query("select id from public.anonymous_installations")).rows).toHaveLength(0);
      expect((await db.query("select id from public.place_live_reports")).rows).toHaveLength(0);
      await expect(db.query("insert into public.buddy_posts(owner_id,city_id,activity_type,approximate_location,starts_at,description,max_participants,expires_at) values ('71111111-1111-4111-8111-111111111111','brno','study','Obejití API','2031-01-01 18:00:00+01','Přímý zápis musí odmítnout databázová oprávnění.',3,'2031-01-02 06:00:00+01')")).rejects.toThrow();
      expect((await db.query("select * from public.service_requests")).rows).toHaveLength(0); expect((await db.query("select * from public.community_events")).rows).toHaveLength(0); await db.exec("reset role");

      await db.query("select set_config('request.jwt.claim.sub',$1,false)", ["71111111-1111-4111-8111-111111111114"]); await db.exec("set role authenticated");
      expect((await db.query<{ is_super_admin: boolean }>("select public.is_super_admin()")).rows[0].is_super_admin).toBe(false);
      expect((await db.query("select id,status from public.place_submissions where id='75111111-1111-4111-8111-111111111111'")).rows).toHaveLength(1);
      await expect(db.query("insert into public.place_comments(place_id,author_id,body) values ('75222222-2222-4222-8222-222222222222','71111111-1111-4111-8111-111111111114','Pokus obejít serverovou validaci komentáře.')")).rejects.toThrow();
      expect((await db.query("update public.community_events set description='Vlastní povolená úprava komunitní akce.' where id='94111111-1111-4111-8111-111111111112' returning id,status")).rows).toEqual([{ id: "94111111-1111-4111-8111-111111111112", status: "pending" }]);
      expect((await db.query("update public.community_events set description='Cizí zakázaná úprava.' where id='93111111-1111-4111-8111-111111111111' returning id")).rows).toHaveLength(0);
      await expect(db.query("update public.community_events set author_id='71111111-1111-4111-8111-111111111112' where id='94111111-1111-4111-8111-111111111112'")).rejects.toThrow();
      await expect(db.query("select public.manage_trusted_event_publisher('71111111-1111-4111-8111-111111111114','grant','Podvržené přidělení','71111111-1111-4111-8111-111111111113')")).rejects.toThrow();
      expect((await db.query("select id from public.profile_permissions")).rows).toHaveLength(0);
      await db.exec("reset role");

      await db.query("select set_config('request.jwt.claim.sub',$1,false)", ["71111111-1111-4111-8111-111111111111"]); await db.exec("set role authenticated");
      expect((await db.query("update public.community_posts set body='Vlastní povolená úprava.' where id='a1111111-1111-4111-8111-111111111111' returning id")).rows).toHaveLength(1);
      await expect(db.query("update public.community_posts set status='active' where id='a1111111-1111-4111-8111-111111111112'")).rejects.toThrow();
      await db.exec("reset role");

      await db.query("select set_config('request.jwt.claim.sub',$1,false)", ["71111111-1111-4111-8111-111111111114"]); await db.exec("set role authenticated");
      expect((await db.query("update public.community_posts set body='Cizí zakázaná úprava.' where id='a1111111-1111-4111-8111-111111111111' returning id")).rows).toHaveLength(0);
      await db.exec("reset role");

      await db.query("select set_config('request.jwt.claim.sub',$1,false)", ["71111111-1111-4111-8111-111111111112"]); await db.exec("set role authenticated");
      expect((await db.query<{ title: string }>("select title from public.academic_events where title like 'RLS %' order by title")).rows.map((row) => row.title)).toEqual(["RLS FEKT", "RLS FIT"]);
      expect((await db.query("update public.academic_events set description='Upraveno městem' where title='RLS FIT' returning id")).rows).toHaveLength(1);
      expect((await db.query("select distinct academic_event_id from public.academic_event_changes")).rows).toHaveLength(2);
      expect((await db.query("select id from public.place_live_reports")).rows).toHaveLength(1);
      expect((await db.query("select id from public.place_submissions where city_id='brno'")).rows).toHaveLength(1);
      expect((await db.query("select id from public.service_requests where id='81111111-1111-4111-8111-111111111111'")).rows).toHaveLength(0); expect((await db.query("select id from public.community_events where source_type='community'")).rows).toHaveLength(3); await db.exec("reset role");

      await db.query("select set_config('request.jwt.claim.sub',$1,false)", ["71111111-1111-4111-8111-111111111113"]); await db.exec("set role authenticated");
      expect((await db.query<{ title: string }>("select title from public.academic_events where title like 'RLS %' order by title")).rows.map((row) => row.title)).toEqual(["RLS FEKT", "RLS FIT"]);
      expect((await db.query("select id from public.anonymous_installations")).rows).toHaveLength(2);
      expect((await db.query("select id from public.saved_items")).rows).toHaveLength(2);
      expect((await db.query("select id from public.place_live_reports")).rows).toHaveLength(1);
      expect((await db.query("select distinct academic_event_id from public.academic_event_changes")).rows).toHaveLength(2);
      expect((await db.query("select profile_id,status from public.profile_permissions")).rows).toEqual([{ profile_id: "71111111-1111-4111-8111-111111111114", status: "revoked" }]);
      expect((await db.query<{ action: string }>("select action from public.profile_permission_audit order by id")).rows.map((row) => row.action)).toEqual(["granted", "suspended", "reactivated", "revoked"]);
      await db.exec("reset role");
    } finally { await db.close(); }
  });
});
