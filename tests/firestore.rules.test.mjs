import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore';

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
