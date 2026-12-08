const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const cache = new Map();
const sent = [];
const testFetch = async (url, options) => {
  assert.equal(url, 'https://api.resend.com/emails', 'unexpected network request');
  sent.push(JSON.parse(options.body));
  return { ok: true, json: async () => ({ id: 'test-message' }) };
};
function load(file) {
  file = path.resolve(file);
  if (cache.has(file)) return cache.get(file);
  const exports = {};
  cache.set(file, exports);
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { exports, require: name => {
        if (name === 'node:crypto' || name === 'crypto') return require('node:crypto');
        if (name.startsWith('@/')) return load(path.resolve(process.cwd(), name.slice(2) + '.ts'));
        if (name.startsWith('.')) return load(path.resolve(path.dirname(file), name + '.ts'));
        return require(name);
      },
      URL, URLSearchParams, AbortSignal, Buffer, TextEncoder, TextDecoder, fetch: testFetch, console, Date, setTimeout, process });
  return exports;
}
(async () => {
  const types = load('lib/insurance/types.ts');
  const { prospectInput, searchInput } = load('lib/insurance/validation.ts');
  const { searchInsurance, searchPublicWeb, normalizeSources } = load('lib/insurance/search.ts');
  const { insuranceDraft, refineInsuranceDraft } = load('lib/insurance/draft.ts');
  assert.equal(types.licenseAgeDays(null), null);
  assert.equal(types.licenseAgeDays('2026-02-30'), null);
  assert.equal(types.licenseAgeDays('2099-01-01'), null);
  assert.equal(types.safePublicUrl('javascript:alert(1)'), '');
  assert.throws(() => searchInput({ track: 'buyers', state: 'CA' }));
  const record = { track: 'recruiting', state: 'AZ', name: 'Example', source: { url: 'https://example.com/profile', title: 'Example' } };
  assert.equal(prospectInput(record, true).first_licensed_on, null);
  assert.throws(() => prospectInput({ ...record, first_licensed_on: '2026-01-01' }, true));
  assert.throws(() => prospectInput({ ...record, stage: 'Policy issued' }, false));
  assert.equal(normalizeSources([{ title: 'A', link: 'https://example.com/a?utm_source=x' }, { title: 'B', link: 'https://example.com/a' }, { title: 'Unsafe', link: 'javascript:alert(1)' }]).length, 1);
  let calls = 0;
  const result = await searchInsurance({ track: 'recruiting', state: 'AZ', query: 'agent' }, {
    serpKey: 'test', ollamaKey: 'test', reserve: async () => true,
    fetch: async url => { calls++; return url.includes('ollama') ? { ok: false, status: 429 } : { ok: true, json: async () => ({ organic_results: [{ title: 'Example', url: 'https://example.com', content: 'Public profile' }] }) }; },
  });
  assert.equal(result.provider, 'serpapi'); assert.equal(result.sources.length, 1); assert.equal(calls, 2);
  const bounded = await searchPublicWeb('Arizona HVAC operations', {
    serpKey: 'test', maxResults: 2, reserve: async () => true,
    fetch: async url => {
      assert.match(url, /num=2/, 'the existing search request is bounded to the requested result count');
      return { ok: true, json: async () => ({ organic_results: [
        { title: 'One', link: 'https://one.example' }, { title: 'Two', link: 'https://two.example' },
        { title: 'Three', link: 'https://three.example' },
      ] }) };
    },
  });
  assert.equal(bounded.sources.length, 2, 'public search results remain bounded after normalization');
  assert.equal(bounded.provider, 'serpapi');
  let reserved = 0;
  const tavily = await searchPublicWeb('Mesa AZ plumber official website', {
    tavilyKey: 'test', serpKey: 'test', maxResults: 3, reserve: async () => { reserved++; return true; },
    fetch: async (url, init) => {
      assert.equal(url, 'https://api.tavily.com/search');
      assert.equal(JSON.parse(init.body).max_results, 3);
      return { ok: true, json: async () => ({ results: [{ title: 'Acme Plumbing', url: 'https://acmeplumbing.example', content: 'Mesa AZ' }] }) };
    },
  });
  assert.equal(tavily.provider, 'tavily', 'free Tavily search is tried first');
  assert.equal(tavily.sources[0].snippet, 'Mesa AZ');
  assert.equal(reserved, 0, 'Tavily does not consume the shared paid-provider budget');
  const fellBack = await searchPublicWeb('Mesa AZ plumber', {
    tavilyKey: 'exhausted', serpKey: 'test', reserve: async () => true,
    fetch: async url => url.startsWith('https://api.tavily.com')
      ? { ok: false, status: 432, json: async () => ({}) }
      : { ok: true, json: async () => ({ organic_results: [{ title: 'Acme', link: 'https://acme.example' }] }) },
  });
  assert.equal(fellBack.provider, 'serpapi', 'an exhausted Tavily plan falls through to the next provider');
  calls = 0;
  await assert.rejects(() => searchInsurance({ track: 'buyers', state: 'OH', query: '' }, { serpKey: 'test', reserve: async () => false, fetch: async () => { calls++; } }));
  assert.equal(calls, 0, 'quota denial makes no network call');
  const base = insuranceDraft({ name: 'Unknown', track: 'recruiting', stage: 'Research' });
  assert.ok(base.body.includes(types.BOOKING_URL));
  assert.throws(() => insuranceDraft({ track: 'buyers', stage: 'Do not contact' }));
  const fallback = await refineInsuranceDraft(base, '', { keys: ['test'], reserve: async () => true, fetch: async () => { throw new Error('secret test'); } });
  assert.equal(fallback.provider, 'template'); assert.ok(!fallback.warning.includes('secret'));

  // ── outreach ────────────────────────────────────────────────────────────
  // The copy that reaches a stranger, and the rules about who may receive it.
  // Everything below is loaded with the network and the database stubbed: what
  // is under test is the decision, not the delivery.
  cache.set(path.resolve('lib/resend.ts'), { sendEmail: async (to, subject) => { sent.push({ to, subject }); return { id: 'test-message' }; } });
  cache.set(path.resolve('lib/email-templates.ts'), { COMPANY_MAILING_ADDRESS: '535 E Southern Ave Ste 6, Mesa, AZ 85204', mailingAddressConfigured: () => true });
  const saved = [];
  let mailboxPeers = [];
  let mailboxError = null;
  cache.set(path.resolve('lib/insurance/db.ts'), {
    insuranceDb: () => ({ from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { targeting: {} }, error: null }), limit: async () => ({ data: [], error: null }), gte: () => ({ limit: async () => ({ data: [], error: null }) }) }), is: () => ({ ilike: () => ({ limit: async () => ({ data: mailboxPeers, error: mailboxError }) }) }) }), update: () => ({ eq: async () => ({ error: null }) }), upsert: async (row) => { saved.push(row); return { error: null }; } }) }),
    reserveInsuranceRequest: async () => true,
    INSURANCE_MONTHLY_CAP: 100,
  });
  const { renderInsuranceEmail, sendRefusal, sendInsuranceTouch, insuranceUnsubscribeUrl } = load('lib/insurance/outreach.ts');

  const person = { id: '11111111-1111-4111-8111-111111111111', name: 'Dana Reyes', track: 'recruiting', state: 'AZ', email: 'dana@example.com', stage: 'Qualified', score: 70, email_sent_count: 0 };

  const touch1 = renderInsuranceEmail(person);
  assert.equal(touch1.touch, 1);
  assert.ok(touch1.html.includes(insuranceUnsubscribeUrl(person.id, person.email)), 'every message carries a working unsubscribe link');
  assert.match(touch1.html, /api\/email\/unsubscribe\?token=/);
  assert.ok(touch1.bodyText.includes('Unsubscribe:'), 'plain text carries the opt-out');
  assert.ok(touch1.bodyText.includes('535 E Southern Ave'), 'CAN-SPAM postal address is present');
  assert.ok(touch1.html.includes(types.BOOKING_URL));
  assert.ok(touch1.html.includes('Hi Dana,'), 'a usable first name is used');
  for (const title of ['Producer Directory Listing 2026', 'Best Life Insurance Agents Near Me', 'Reyes Insurance Agency LLC', 'dana_reyes', 'Top 10 Producers In Arizona Reviewed']) {
    assert.ok(renderInsuranceEmail({ ...person, name: title }).html.includes('Hi there,'),
      `a page title is never greeted as a first name: ${title}`);
  }
  // Claims about the RECIPIENT that the data cannot support at the moment they
  // read it. Peter describing himself as a licensed agent is a fact about the
  // sender and stays.
  for (const touch of [0, 1, 2]) {
    for (const track of ['recruiting', 'buyers']) {
      const body = renderInsuranceEmail({ ...person, track, email_sent_count: touch }).bodyText.toLowerCase();
      for (const forbidden of [
        '$', 'guarantee', 'free leads', 'qualified leads', 'commission split', 'six figure',
        'your license', 'your npn', 'newly licensed', 'you are shopping', 'you\'re shopping',
        'carrier appointment', 'we know you', 'i saw that you need',
      ]) {
        assert.ok(!body.includes(forbidden), `touch ${touch + 1} (${track}) must not claim "${forbidden}"`);
      }
    }
  }
  assert.equal(renderInsuranceEmail({ ...person, email_sent_count: 5 }).touch, 3, 'the sequence never runs past three touches');

  // Who may not be mailed, and why.
  assert.equal(sendRefusal(person, 40), null);
  assert.equal(sendRefusal({ ...person, email: '' }, 40), 'no email address');
  assert.equal(sendRefusal({ ...person, opt_out: true }, 40), 'asked not to be contacted');
  assert.equal(sendRefusal({ ...person, stage: 'Do not contact' }, 40), 'asked not to be contacted');
  assert.equal(sendRefusal({ ...person, complained: true }, 40), 'asked not to be contacted');
  assert.equal(sendRefusal({ ...person, bounced: true }, 40), 'address failed');
  assert.equal(sendRefusal({ ...person, replied_at: '2026-09-01T00:00:00Z' }, 40), 'already replied');
  assert.equal(sendRefusal({ ...person, email_sent_count: 3 }, 40), 'sequence complete');
  assert.equal(sendRefusal({ ...person, stage: 'Meeting booked' }, 40), 'stage is closed');
  assert.equal(sendRefusal({ ...person, score: null }, 40), 'not qualified yet');
  assert.equal(sendRefusal({ ...person, score: 39 }, 40), 'not qualified yet');

  const outcome = await sendInsuranceTouch(person, { dailyCap: 10, minScore: 40 });
  assert.equal(outcome.sent, true);
  assert.equal(outcome.messageId, 'test-message');
  assert.equal(saved[0].insurance_prospect_id, person.id, 'the outbox row carries the prospect so finalization can do the bookkeeping');
  assert.equal(saved[0].idempotency_key, `ins-${person.id}-touch-1`, 'a replay reuses one key rather than mailing twice');
  assert.equal(saved[0].send_limit, 10);
  const refused = await sendInsuranceTouch({ ...person, opt_out: true }, { dailyCap: 10, minScore: 40 });
  assert.equal(refused.sent, false);
  assert.equal(sent.length, 1, 'a refused send never reaches the provider');
  mailboxPeers = [{ id: 'another-record', email: person.email.toUpperCase() }];
  const shared = await sendInsuranceTouch(person, { dailyCap: 10, minScore: 40 });
  assert.equal(shared.sent, false);
  assert.match(shared.reason, /shared mailbox/);
  mailboxPeers = []; mailboxError = { message: 'fixture lookup failure' };
  const unverified = await sendInsuranceTouch(person, { dailyCap: 10, minScore: 40 });
  assert.equal(unverified.sent, false);
  assert.match(unverified.reason, /identity could not be verified/);
  assert.equal(sent.length, 1, 'duplicate and failed identity checks never send');
  assert.equal(saved.length, 1, 'duplicate and failed identity checks never queue');
  mailboxError = null;



  // ── source policy ───────────────────────────────────────────────────────
  // The first live run imported ten LinkedIn profiles and ten quote farms and
  // produced zero contactable leads. These are the rules that stop that.
  const sources = load('lib/insurance/sources.ts');
  for (const junk of ['https://quickquote.com/az', 'https://www.insuranceopedia.com/best', 'https://www.indeed.com/q-insurance-agent', 'https://financial-advisorpro.com/term-life-mesa']) {
    assert.equal(sources.isImportable(junk, 'recruiting'), false, `must refuse ${junk}`);
    assert.equal(sources.isImportable(junk, 'buyers'), false, `must refuse ${junk}`);
  }
  // A captive agent is a recruiting target and a competitor to a buyer.
  const captive = 'https://www.statefarm.com/agent/us/az/phoenix/dale-wilson';
  assert.equal(sources.isImportable(captive, 'recruiting'), true, 'a captive agent is worth recruiting');
  assert.equal(sources.isImportable(captive, 'buyers'), false, 'a carrier page is not a buyer');
  assert.equal(sources.sourceKind(captive), 'agency', "a captive agent's page is their shopfront");
  for (const keep of ['https://mycornerstoneinsurance.com/about/', 'https://www.linkedin.com/in/chajon', 'https://www.experience.com/reviews/john-7318415']) {
    assert.equal(sources.isImportable(keep), true, `must keep ${keep}`);
  }
  assert.equal(sources.sourceKind('https://www.linkedin.com/in/chajon'), 'profile');
  assert.equal(sources.sourceKind('https://www.experience.com/reviews/john-7318415'), 'directory');
  assert.equal(sources.sourceKind('https://mycornerstoneinsurance.com/about/'), 'agency');
  assert.equal(sources.sourceKind('https://someagency.com/blog/best-life-insurance-2026'), 'content');

  // How a record can actually be worked, which is what the board shows.
  assert.equal(sources.reachability({ email: 'a@b.com', phone: '' }).channel, 'email');
  assert.equal(sources.reachability({ email: '', phone: '(602) 555-0100' }).channel, 'phone');
  const manual = sources.reachability({ email: '', phone: '', source: { url: 'https://www.linkedin.com/in/x' } });
  assert.equal(manual.channel, 'manual');
  assert.match(manual.note, /Profile network/);

  // The hosted search API returned NOTHING for queries loaded with quotes and
  // OR operators, so the curated set must stay plain.
  for (const track of ['recruiting', 'buyers']) {
    for (const template of sources.DEFAULT_QUERIES[track]) {
      assert.ok(!/["]|\bOR\b|site:|intitle:/.test(template), `query must not use search operators: ${template}`);
      // search.ts appends the territory; a template that names one too produced
      // "life insurance producer Ohio linkedin profile Ohio" on a live run.
      for (const name of ['Arizona', 'Ohio', 'Michigan', 'Virginia', 'South Carolina', '{state}']) {
        assert.ok(!template.includes(name), `query must not name a state, search.ts adds it: ${template}`);
      }
    }
  }


  // ── duplicate detection ─────────────────────────────────────────────────
  // Two source pages, one person. And the opposite trap: five producers at one
  // agency share a single office number, so a phone match alone must never
  // merge them.
  const dedupe = load('lib/insurance/dedupe.ts');
  assert.equal(dedupe.normalizeEmail(' June@JuneLifeInsurance.com '), 'june@junelifeinsurance.com');
  assert.equal(dedupe.normalizeEmail('not an address'), '');
  assert.equal(dedupe.normalizePhone('+1 (908) 339-7723'), '9083397723');
  assert.equal(dedupe.normalizePhone('908-339'), '');

  const a = { id: 'a', name: 'June Carter', email: 'june@junelifeinsurance.com', phone: '', created_at: '2026-09-01T00:00:00Z' };
  const b = { id: 'b', name: 'Crosspointe VA Whole Life Insurance', email: 'June@JuneLifeInsurance.com', phone: '', created_at: '2026-09-02T00:00:00Z' };
  const emailMatch = dedupe.findDuplicate(b, [a]);
  assert.equal(emailMatch && emailMatch.reason, 'email', 'one mailbox is one business');

  // Same office line, two different producers — the exact shape that would
  // delete real people if phone alone were trusted.
  const office1 = { id: 'c', name: 'Candice D Short', email: '', phone: '(803) 287-2349', created_at: '2026-09-01T00:00:00Z' };
  const office2 = { id: 'd', name: 'Catherine Sherer', email: '', phone: '(803) 287-2349', created_at: '2026-09-02T00:00:00Z' };
  assert.equal(dedupe.findDuplicate(office2, [office1]), null, 'a shared office number is not one person');

  // Same person, same line, one listing carrying credentials.
  const cred1 = { id: 'e', name: 'Jeremy Smith', email: '', phone: '(989) 463-2450', created_at: '2026-09-01T00:00:00Z' };
  const cred2 = { id: 'f', name: 'Jeremy Smith, CLU®', email: '', phone: '989.463.2450', created_at: '2026-09-02T00:00:00Z' };
  const phoneMatch = dedupe.findDuplicate(cred2, [cred1]);
  assert.equal(phoneMatch && phoneMatch.reason, 'phone and name');

  // A nickname is not a rule a machine should apply.
  assert.equal(dedupe.sameName('Rebecca Lythgoe Huddleston', 'Beckey Huddleston'), false);
  assert.equal(dedupe.sameName('Huddleston', 'Huddleston'), false, 'a surname alone is not an identity');
  assert.equal(dedupe.sameName('Jeremy Smith', 'Jeremy Smith Insurance Agency'), true);

  // The older record keeps the history; a tie goes to the one that can be mailed.
  assert.equal(dedupe.survivor(a, b).keep.id, 'a');
  const tieOld = { id: 'g', email: '', created_at: '2026-09-01T00:00:00Z' };
  const tieNew = { id: 'h', email: 'x@y.com', created_at: '2026-09-01T00:00:00Z' };
  assert.equal(dedupe.survivor(tieOld, tieNew).keep.id, 'h');

  // Nothing to match on is not a match.
  assert.equal(dedupe.findDuplicate({ id: 'i', name: 'Nobody', email: '', phone: '' }, [a, office1]), null);


  // Company fit is evidence-based and distinct from the old source score.
  const fit = load('lib/insurance/fit.ts');
  const profile = fit.targetProfile({ company: 'Example Agency', offer: 'Life insurance producer opportunity', must_haves: ['Life insurance experience'], dealbreakers: ['Retired from insurance'], search_terms: 'life insurance producer' });
  assert.throws(() => fit.targetProfile({ ...profile, must_haves: [] }));
  assert.throws(() => fit.targetProfile({ ...profile, company: '' }));
  assert.throws(() => fit.targetProfile({ ...profile, dealbreakers: Array(9).fill('x') }));
  const subject = { ...person, source: { url: 'https://example.com/dana', title: 'Dana Reyes', snippet: 'Dana Reyes is a life insurance producer based in Arizona.', published: null } };
  const evidence = [{ ...subject.source, observed_at: new Date().toISOString() }];
  const matches = fit.fitCriteria(profile, subject).map(c => ({ result: c.kind === 'required' ? 'supported' : 'unknown', source_url: subject.source.url, quote: subject.source.snippet }));
  const goodFit = fit.assessFit(profile, subject, evidence, { checks: matches }, 'test');
  assert.equal(goodFit.verdict, 'potential_fit');
  assert.equal(goodFit.confidence, 'medium', 'excerpts never become high-confidence verification');
  assert.equal(fit.fitIsCurrent(goodFit, profile, subject), true);
  assert.equal(sendRefusal({ ...subject, fit_assessment: goodFit }, 40, profile), null);
  assert.equal(sendRefusal(subject, 40, profile), 'company fit needs research', 'high source score alone cannot qualify');
  assert.equal(fit.fitIsCurrent(goodFit, { ...profile, offer: 'Different offer' }, subject), false);
  assert.equal(fit.fitIsCurrent(goodFit, profile, { ...subject, name: 'Another Person' }), false);
  assert.equal(fit.fitIsCurrent(goodFit, profile, subject, Date.now() + 31 * 86400000), false);
  assert.equal(fit.fitIsCurrent({ ...goodFit, assessed_at: '2099-01-01' }, profile, subject), false);
  for (const change of [ { source_url: 'https://invented.example/claim' }, { quote: 'Dana is eager to change agencies and earns a million dollars.' }, { result: 'yes' } ]) {
    const tampered = matches.map((m, i) => i === 0 ? { ...m, ...change } : m);
    assert.equal(fit.assessFit(profile, subject, evidence, { checks: tampered }, 'test').verdict, 'needs_research', 'invented citations and malformed output cannot pass');
  }
  assert.equal(fit.assessFit(profile, subject, evidence, {}, 'test').verdict, 'needs_research');
  const failed = matches.map((m, i) => i === 0 ? { ...m, result: 'contradicted' } : m);
  assert.equal(fit.assessFit(profile, subject, evidence, { checks: failed }, 'test').verdict, 'not_fit');
  const excluded = matches.map((m, i) => i === matches.length - 1 ? { ...m, result: 'supported' } : m);
  assert.equal(fit.assessFit(profile, subject, evidence, { checks: excluded }, 'test').verdict, 'not_fit');
  assert.match(fit.fitPrompt(profile, { ...subject, track: 'buyers' }, evidence), /explicitly asked for insurance help/);
  // Research persists a verdict and updates qualification for this exact person.
  const fitWrites = [];
  cache.set(path.resolve('lib/ai-providers.ts'), { getChain: () => [], runChainJson: async () => ({ data: { checks: matches }, provider: 'test' }) });
  cache.set(path.resolve('lib/insurance/db.ts'), { insuranceDb: () => ({
    from: table => ({ update: value => ({ eq: async (key, id) => { fitWrites.push({ table, value, id }); return { error: null }; } }), insert: async () => ({ error: null }) }),
    rpc: async (name, args) => { fitWrites.push({ name, args }); return { error: null }; },
  }) });
  const { researchInsuranceFit } = load('lib/insurance/fit-research.ts');
  const researched = await researchInsuranceFit(subject, profile, false);
  assert.equal(researched.assessment.verdict, 'potential_fit');
  assert.equal(researched.score, 100);
  assert.equal(fitWrites[0].id, subject.id);
  assert.equal(fitWrites[1].args.p_id, subject.id);
  assert.equal(fitWrites[1].name, 'save_insurance_score');
  assert.equal(researched.assessment.evidence[0].observed_at, null, 'old discovery evidence never gets a fabricated retrieval date');


  console.log('PASS insurance validation, unknown license dates, deduplication, search fallback, quota, suppression, instant draft fallback, outreach copy, send refusals, one-key sends, source filtering, reachability, duplicate detection, company-fit evidence and research persistence');
})().catch(error => { console.error(error); process.exit(1); });
