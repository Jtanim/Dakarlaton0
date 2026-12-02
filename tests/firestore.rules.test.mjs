import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteField, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';

let env;
const profile = { id: 'alice', email: 'alice@example.com', fullName: 'Alice', role: 'designer', phoneNumber: 'private' };
const job = { id: 'job1', title: 'Designer', company: 'Company', category: 'Design', type: 'Full-time', location: 'Riyadh', salary: '100', employerId: 'employer', contactEmail: 'hr@example.com', status: 'published', applicantCount: 0 };
const application = { id: 'app1', jobId: 'job1', applicantId: 'alice', applicantEmail: 'alice@example.com', coverLetter: 'Hello' };
const db = (uid, email, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified }).firestore();

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-dakarlaton', firestore: { rules: readFileSync('firestore.rules', 'utf8') } });
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await setDoc(doc(firestore, 'users/alice'), profile);
    await setDoc(doc(firestore, 'jobs/job1'), job);
    await setDoc(doc(firestore, 'applications/app1'), application);
  });
});
after(async () => { await env.cleanup(); });

test('private user profiles are visible only to their owner or admins', async () => {
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'users/alice')));
  await assertFails(getDoc(doc(db('bob', 'bob@example.com'), 'users/alice')));
  await assertSucceeds(getDoc(doc(db('alice', 'alice@example.com'), 'users/alice')));
});
test('only an owner can create a public profile, without private fields', async () => {
  const alice = db('alice', 'alice@example.com');
  await assertFails(setDoc(doc(alice, 'public_profiles/alice'), profile));
  await assertFails(setDoc(doc(db('bob', 'bob@example.com'), 'public_profiles/alice'), { id: 'alice', fullName: 'Alice', role: 'designer' }));
  await assertSucceeds(setDoc(doc(alice, 'public_profiles/alice'), { id: 'alice', fullName: 'Alice', role: 'designer', skills: [] }));
  await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'public_profiles/alice')));
});
test('only verified signed-in employers can create their own jobs', async () => {
  await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'jobs/new'), { ...job, id: 'new' }));
  await assertFails(setDoc(doc(db('employer', 'hr@example.com', false), 'jobs/new'), { ...job, id: 'new' }));
  await assertFails(setDoc(doc(db('other', 'other@example.com'), 'jobs/new'), { ...job, id: 'new' }));
  await assertSucceeds(setDoc(doc(db('employer', 'hr@example.com'), 'jobs/new'), { ...job, id: 'new' }));
});
test('strangers cannot alter job status or applicant counts', async () => {
  const anonymous = env.unauthenticatedContext().firestore();
  await assertFails(updateDoc(doc(anonymous, 'jobs/job1'), { status: 'expired' }));
  await assertFails(updateDoc(doc(anonymous, 'jobs/job1'), { applicantCount: 999 }));
  await assertSucceeds(updateDoc(doc(db('employer', 'hr@example.com'), 'jobs/job1'), { status: 'expired' }));
});
test('applications require verified identity and scoped history queries', async () => {
  const alice = db('alice', 'alice@example.com');
  await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'applications/app2'), { ...application, id: 'app2' }));
  await assertFails(setDoc(doc(db('bob', 'bob@example.com'), 'applications/app2'), { ...application, id: 'app2' }));
  await assertSucceeds(setDoc(doc(alice, 'applications/app2'), { ...application, id: 'app2' }));
  await assertSucceeds(getDocs(query(collection(alice, 'applications'), where('applicantId', '==', 'alice'))));
  await assertFails(getDocs(collection(alice, 'applications')));
});
test('an unverified admin email cannot grant administrator access', async () => {
  await assertFails(getDoc(doc(db('impostor', 'tanimmkd@gmail.com', false), 'users/alice')));
});

test('employers can query applications for their own job, but not another employer’s job', async () => {
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), 'jobs/job2'), { ...job, id: 'job2' });
  });
  await assertSucceeds(getDocs(query(collection(db('employer', 'hr@example.com'), 'applications'), where('jobId', '==', 'job1'))));
  await assertSucceeds(getDocs(query(collection(db('employer', 'hr@example.com'), 'applications'), where('jobId', '==', 'job2'))));
  await assertFails(getDocs(query(collection(db('other', 'other@example.com'), 'applications'), where('jobId', '==', 'job1'))));
});
test('draft jobs are private while published jobs remain publicly queryable', async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), 'jobs/draft'), { ...job, id: 'draft', status: 'draft' });
    await setDoc(doc(context.firestore(), 'jobs/scheduled'), { ...job, id: 'scheduled', status: 'scheduled' });
  });
  const anonymous = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(anonymous, 'jobs/draft')));
  await assertFails(getDoc(doc(anonymous, 'jobs/scheduled')));
  await assertSucceeds(getDoc(doc(db('employer', 'hr@example.com'), 'jobs/draft')));
  await assertSucceeds(getDocs(query(collection(anonymous, 'jobs'), where('status', '==', 'published'))));
  await assertSucceeds(getDocs(query(collection(db('employer', 'hr@example.com'), 'jobs'), where('employerId', '==', 'employer'))));
  await assertFails(getDocs(collection(anonymous, 'jobs')));
});
test('publishing now removes the future scheduled date', async () => {
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), 'jobs/scheduled'), { ...job, id: 'scheduled', status: 'scheduled', scheduledAt: '2099-01-01T00:00:00.000Z' });
  });
  const ref = doc(db('employer', 'hr@example.com'), 'jobs/scheduled');
  await assertSucceeds(updateDoc(ref, { status: 'published', scheduledAt: deleteField() }));
  const snapshot = await assertSucceeds(getDoc(doc(env.unauthenticatedContext().firestore(), 'jobs/scheduled')));
  if ('scheduledAt' in snapshot.data()) throw new Error('scheduledAt was not removed');
});
test('subscriptions and contact messages can be submitted but cannot be read publicly', async () => {
  const anonymous = env.unauthenticatedContext().firestore();
  await assertSucceeds(setDoc(doc(anonymous, 'subscriptions/sub-1'), { id: 'sub-1', email: 'subscriber@example.com', subscribedAt: '2026-12-02' }));
  await assertFails(getDoc(doc(anonymous, 'subscriptions/sub-1')));
  await assertSucceeds(setDoc(doc(anonymous, 'contact_messages/msg-1'), { id: 'msg-1', fullName: 'Alice', email: 'alice@example.com', message: 'Hello', createdAt: '2026-12-02' }));
  await assertFails(getDoc(doc(anonymous, 'contact_messages/msg-1')));
});
test('only explicitly selected legacy public listings remain readable and accept applications', async () => {
  await env.withSecurityRulesDisabled(async context => {
    const legacy = { ...job, id: 'job-autocad-riyadh' };
    delete legacy.status;
    await setDoc(doc(context.firestore(), 'jobs/job-autocad-riyadh'), legacy);
    await setDoc(doc(context.firestore(), 'jobs/unknown-legacy'), { ...legacy, id: 'unknown-legacy' });
  });
  const anonymous = env.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(anonymous, 'jobs/job-autocad-riyadh')));
  await assertFails(getDoc(doc(anonymous, 'jobs/unknown-legacy')));
  await assertSucceeds(setDoc(doc(db('alice', 'alice@example.com'), 'applications/legacy-app'), { ...application, id: 'legacy-app', jobId: 'job-autocad-riyadh' }));
});
