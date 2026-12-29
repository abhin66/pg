// Shared settings are a single JSON row. Read it afresh, change only the requested
// fields, and verify storage with an independent read before reporting success.
const PgShared = (() => {
  const denied = err => ['42501','PGRST301','PGRST303'].includes(err?.code) ||
    [401,403].includes(err?.status) || /permission denied|row.level security/i.test(err?.message || '');
  const conflict = () => Object.assign(new Error('Shared settings changed. Reload and check the saved details.'), {code:'STALE'});
  const rent = data => ({
    upi: typeof data?.upi === 'string' ? data.upi.trim() : '',
    acn: typeof data?.acn === 'string' ? data.acn.trim() : '',
    pq: typeof data?.pq === 'string' ? data.pq : ''
  });
  const sameRent = (a,b) => JSON.stringify(rent(a)) === JSON.stringify(rent(b));
  async function read(client) {
    const {data,error} = await client.from('app_state').select('data').eq('key','pub').maybeSingle();
    if (error) throw error;
    if (!data) return null;
    if (!data.data || typeof data.data !== 'object' || Array.isArray(data.data)) {
      throw new Error('Invalid shared settings. Please check the database.');
    }
    return data.data;
  }

  // Compare-and-set protects against a concurrent menu edit or another admin.
  // An UPDATE of an existing row never needs INSERT or DELETE privileges.
  async function patch(client, fields, expected, active) {
    const before = await read(client);
    const matches = data => data && Object.keys(fields).every(key =>
      JSON.stringify(data[key]) === JSON.stringify(fields[key]));
    if (!active()) throw conflict();
    if (matches(before)) return before;
    if (expected !== undefined && !sameRent(expected, before)) throw conflict();
    const writeId = crypto.randomUUID();
    const next = {...before, ...fields, sharedRevision:writeId};
    let request;
    if (before) {
      request = client.from('app_state').update({data:next}).eq('key','pub');
      request = before.sharedRevision == null
        ? request.is('data->>sharedRevision', null)
        : request.eq('data->>sharedRevision', before.sharedRevision);
    } else {
      request = client.from('app_state').insert({key:'pub', data:next});
    }
    const {data, error} = await request.select('key').maybeSingle();
    if (error) throw error;
    if (data?.key !== 'pub') {
      const latest = await read(client);
      if (latest?.sharedRevision !== before?.sharedRevision) throw conflict();
      throw Object.assign(new Error('No row was writable.'), {code:'42501'});
    }
    const saved = await read(client);
    if (!matches(saved)) throw conflict();
    return saved;
  }

  function create(client, active) {
    let queue = Promise.resolve();
    function put(fields, expected) {
      const task = queue.then(() => patch(client, fields, expected, active));
      queue = task.catch(() => {});
      return task;
    }
    return {
      publishRent: (fields, expected) => put(rent(fields), expected),
      publishMenu: (meals,tm) => put(JSON.parse(JSON.stringify({meals,tm})))
    };
  }
  return {create, denied, read, rent, sameRent};
})();
