import React, { useEffect, useState } from 'react';
import { collection, db, onSnapshot, query, where } from '../lib/firebase';
import type { JobApplication, JobListing } from '../types';

interface Props { jobs: JobListing[]; }

export const EmployerApplications: React.FC<Props> = ({ jobs }) => {
  const [byJob, setByJob] = useState<Record<string, JobApplication[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const jobIds = jobs.map(job => job.id).sort().join('|');

  useEffect(() => {
    setByJob({});
    setErrors({});
    if (!jobIds) return;
    const unsubscribers = jobIds.split('|').map(jobId => onSnapshot(
      query(collection(db, 'applications'), where('jobId', '==', jobId)),
      snapshot => {
        setByJob(current => ({ ...current, [jobId]: snapshot.docs.map(item => item.data() as JobApplication) }));
        setErrors(current => { const next = { ...current }; delete next[jobId]; return next; });
      },
      () => setErrors(current => ({ ...current, [jobId]: 'Could not load applications for this listing.' }))
    ));
    return () => unsubscribers.forEach(unsubscribe => unsubscribe());
  }, [jobIds]);

  if (!jobs.length) return <p className="text-sm text-stone-600">Sign in to see applications for your listings.</p>;
  return <div className="space-y-5">
    {jobs.map(job => <section key={job.id} className="rounded-2xl border border-stone-200 p-4 space-y-3">
      <h4 className="font-bold text-stone-900">{job.title} <span className="text-xs font-normal text-stone-500">({byJob[job.id]?.length ?? 0} applications)</span></h4>
      {errors[job.id] ? <p role="alert" className="text-sm text-red-700">{errors[job.id]}</p> : !byJob[job.id] ? <p className="text-sm text-stone-500">Loading applications…</p> : byJob[job.id].length === 0 ? <p className="text-sm text-stone-500">No applications yet.</p> : byJob[job.id].map(application => <article key={application.id} className="rounded-xl bg-stone-50 p-3 space-y-1 text-sm">
        <p className="font-semibold">{application.applicantName}</p>
        <a className="text-purple-700 underline break-all" href={`mailto:${application.applicantEmail}`}>{application.applicantEmail}</a>
        <p className="whitespace-pre-wrap">{application.coverLetter}</p>
        {application.proposedRate && <p>Proposed rate: {application.proposedRate}</p>}
        {application.portfolioUrl && /^https?:\/\//i.test(application.portfolioUrl) && <a className="text-purple-700 underline break-all" href={application.portfolioUrl} target="_blank" rel="noopener noreferrer">View portfolio</a>}
        {application.selectedProjects?.map(project => <div key={project.id} className="border-t border-stone-200 pt-2 mt-2">
          <p className="font-medium">{project.title}</p>
          <p className="whitespace-pre-wrap">{project.description}</p>
          {project.projectUrl && /^https?:\/\//i.test(project.projectUrl) && <a className="text-purple-700 underline break-all" href={project.projectUrl} target="_blank" rel="noopener noreferrer">View project</a>}
        </div>)}
      </article>)}
    </section>)}
  </div>;
};
