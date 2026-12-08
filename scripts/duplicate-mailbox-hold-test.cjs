const {readFileSync}=require('node:fs');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const ts=require('typescript');
const root='lib/';
function load(file,imports){
  const exports={};
  vm.runInNewContext(ts.transpileModule(readFileSync(root+file+'.ts','utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText,{exports,require:name=>{if(!Object.hasOwn(imports,name))throw Error(name);return imports[name]},process:{env:{RESEND_API_KEY:'fake'}},console:{log(){},error(){},warn(){}},setTimeout,clearTimeout,URL});
  return exports;
}
const identity=load('outreach-identity',{});
const mailPolicy=load('mail-policy',{});
const suppression=load('email-suppression',{});
const {DUPLICATE_MAILBOX_HOLD}=identity;
const errorModule=load('email-outbox',{
  '@supabase/supabase-js':{createClient:()=>({})},resend:{Resend:class{}},
  'node:crypto':{randomUUID:()=> 'mock-id'},'@/lib/outreach-identity':identity,
  '@/lib/email-templates':{sendBlockedReason:()=>null},
  '@/lib/contact-basis':{hasVerifiedContactBasis:value=>String(value||'').includes('published on https://')},
  '@/lib/acquisition-qualification':{hasVerifiedOperationalNeedForAutomaticOutreach:()=>true},
  '@/lib/mail-policy':mailPolicy,'@/lib/email-suppression':suppression,
});
const {PersistedEmailReviewHoldError,PersistedEmailCancelledError}=errorModule;
async function main(){
  const {hasSourcedOperationalNeed}=load('acquisition-qualification',{});
  const fact='Several estimates remain open because nobody owns follow-up';
  const qualified={main_pain_point:fact,best_attack_angle:'Workflow implementation for estimate ownership'};
  const source={signal:'Outreach fact (LLM verified)',evidence_type:'verified',value:fact,source_url:'https://example.com/evidence',identity_score:80,match_reasons:['business name'],corroboration_count:2};
  assert.equal(hasSourcedOperationalNeed({pain_point:fact,lead_internet_observations:[source]},qualified),true);
  assert.equal(hasSourcedOperationalNeed({pain_point:fact},qualified),false);
  assert.equal(hasSourcedOperationalNeed({pain_point:fact,lead_internet_observations:[{...source,evidence_type:'single_source',corroboration_count:1}]},qualified),true);
  assert.equal(hasSourcedOperationalNeed({pain_point:fact,lead_internet_observations:[source]},{...qualified,best_attack_angle:'Website redesign'}),false);
  assert.equal(hasSourcedOperationalNeed({pain_point:fact,lead_internet_observations:[source]},{...qualified,main_pain_point:'A different wording for the same documented need'}),true);
  let saved;
  let providerCalls=0;
  const recipient='same@example.invalid';
  const peer=[{id:'one',email:recipient,tenant_id:'tenant'},{id:'two',email:recipient.toUpperCase(),tenant_id:'tenant'}];
  const db={from(table){
    let columns='';
    const q={select(c){columns=c;return q},eq:()=>q,ilike:()=>q,in:()=>q,
      limit:async()=>({data:table==='leads'?peer:[],error:null}),
      upsert:async()=>({error:null}),update(value){saved=value;return q},
      then(resolve){resolve({error:null})},
      single:async()=>({error:null,data:table==='email_outbox'
        ? {id:'held',lead_id:'one',recipient,message_type:'email_1',status:'pending'}
        : columns==='tenant_id'?{tenant_id:'tenant'}:{email:recipient,status:'Ready for Outreach',contact_basis:'Business email published on https://example.com',tenant_id:'tenant',state:'AZ',lead_ai_summaries:[{lead_score:75,best_attack_angle:'Workflow implementation'}],lead_internet_observations:[]}}),
    };return q;
  },rpc(name){if(name==='founding_tenant_id')return Promise.resolve({data:'tenant',error:null});providerCalls++;throw Error('Unexpected provider claim: '+name);}};
  const {sendSavedEmail}=load('email-outbox',{
    '@supabase/supabase-js':{createClient:()=>db},resend:{Resend:class{constructor(){providerCalls++;}}},
    'node:crypto':{randomUUID:()=> 'mock-id'},'@/lib/outreach-identity':identity,
    '@/lib/email-templates':{sendBlockedReason:()=>null},
    '@/lib/contact-basis':{hasVerifiedContactBasis:value=>String(value||'').includes('published on https://')},
    '@/lib/acquisition-qualification':{hasVerifiedOperationalNeedForAutomaticOutreach:()=>true},
    '@/lib/mail-policy':mailPolicy,'@/lib/email-suppression':suppression,
  });
  await assert.rejects(()=>sendSavedEmail(recipient,'subject','body'),e=>e.name==='PersistedEmailReviewHoldError');
  assert.equal(saved.status,'needs_review');
  assert.equal(saved.error_message,DUPLICATE_MAILBOX_HOLD);
  assert.equal(providerCalls,0);

  const list=['held','eligible'].map(id=>({id,business_name:id,email:id+'@example.invalid',contact_basis:'Business email published on https://example.invalid',industry:'roofing',state:'AZ',tenant_id:'tenant',lead_ai_summaries:[{lead_score:75}]}));
  const pipelineDb={from(table){
    const q={select:()=>q,eq:()=>q,gte:()=>q,not:()=>q,neq:()=>q,lt:()=>q,in:()=>q,is:()=>q,update:()=>q,
      then(resolve){resolve({count:0,error:null});},limit:async()=>({data:list,error:null}),
      single:async()=>({data:{niches:['roofing']},error:null})};
    return q;
  },rpc(name){if(name==='founding_tenant_id')return Promise.resolve({data:'tenant',error:null});throw Error(name)}};
  const getPipeline=sendEmail=>load('automation',{
    '@supabase/supabase-js':{createClient:()=>pipelineDb},'@/lib/ai-scoring':{},'@/lib/acquisition-qualification':{hasVerifiedOperationalNeedForAutomaticOutreach:()=>true,getSourcedOperationalEvidence:()=>[]},'@/lib/resend':{sendEmail},'@/lib/outreach-identity':identity,
    '@/lib/contact-basis':{hasVerifiedContactBasis:value=>String(value||'').includes('published on https://')},'@/lib/server-app-origin':{serverAppOrigin:()=> 'https://crm.example.invalid'},
    '@/lib/email-outbox':{PersistedEmailReviewHoldError,PersistedEmailCancelledError},
    '@/lib/mail-policy':mailPolicy,
    '@/lib/email-templates':{sendBlockedReason:()=>null,renderOutreachEmail:()=>({subject:'subject',html:'body',bodyText:'body'})},
    '@/lib/outreach-markets':{marketApproved:()=>true},'@/lib/email-sequence':{},'@/lib/audit':{},
    '@/lib/lead-stats':{phoenixDayStartIso:()=>''},'@/lib/email-validation':{checkMailability:async email=>({ok:true,email})},
    '@/lib/internet-intelligence':{verifiedOutreachDetail:()=>null},'@/lib/score-thresholds':{scoreAllowsSend:()=>true,FALLBACK_SCORE:50,SCORE_SEND_THRESHOLD:60},
  });
  const attempted=[];
  const outcome=await getPipeline(async email=>{attempted.push(email);if(email.startsWith('held'))throw new PersistedEmailReviewHoldError('synthetic-key',DUPLICATE_MAILBOX_HOLD);if(email.startsWith('cancelled'))throw new PersistedEmailCancelledError('synthetic-cancelled-key');}).runAutomationPhase('send');
  assert.equal(outcome.heldForReview,1);
  assert.equal(outcome.sent,1);
  assert.deepEqual(attempted,['held@example.invalid','eligible@example.invalid']);
  let attempts=0;
  await assert.rejects(()=>getPipeline(async()=>{attempts++;throw new Error('Unknown delivery state')}).runAutomationPhase('send'),/Unknown delivery state/);
  assert.equal(attempts,1);
  console.log('Passed: duplicate hold persisted, no provider claim for held address, next eligible record proceeds, unknown delivery error stops the batch.');
}
main().catch(e=>{console.error(e);process.exitCode=1});
