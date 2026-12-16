export async function readAuditRows(makeQuery) {
  const pageSize = 500;
  const rows = [];
  let cursor;

  for (;;) {
    let query = makeQuery().order("id").limit(pageSize);
    if (cursor) query = query.gt("id", cursor);
    const { data, error } = await query;
    if (error) throw error;

    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) return rows;
    cursor = page.at(-1).id;
  }
}
