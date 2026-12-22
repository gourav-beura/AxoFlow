import { Link, useLocation, useParams } from "react-router";
import { applicationView } from "../../api/load.ts";
import type { Application, Job } from "../../api/load.ts";
import { Chip } from "../../components/Chip.tsx";
import { FieldList } from "../../components/FieldList.tsx";
import { jobsHref } from "../../components/hiddenFilter.ts";
import { PlainText } from "../../components/PlainText.tsx";
import { jobFields, text } from "./jobFields.ts";

function JobsBack() {
  const { search } = useLocation();
  return (
    <Link to={jobsHref(search)} className="btn ghost">
      Jobs
    </Link>
  );
}

function JobHeader({ job }: { job: Job }) {
  return (
    <div className="row wrap">
      <JobsBack />
      {job.paused ? <Chip label="Paused" tone="orange" /> : null}
      {job.guided ? <Chip label="Guided" tone="gray" /> : null}
      {job.stage === "needs_you" ? <Chip label="Needs you" tone="orange" /> : null}
      {job.stage === "with_you" ? <Chip label="With you" tone="orange" /> : null}
      {job.stage === "saved" ? <Chip label="Saved" tone="gray" /> : null}
      {job.stage === "skipped" ? <Chip label="Skipped" tone="gray" /> : null}
      {job.stage === "failed" ? <Chip label="Failed" tone="red" /> : null}
      {job.stage === "submitted" || job.stage === "confirmed" ? <Chip label="Submitted" tone="green" /> : null}
    </div>
  );
}

function JobSection({ job }: { job: Job }) {
  return (
    <section className="card cardp stack">
      <h2 className="h">Job</h2>
      <FieldList fields={jobFields(job)} />
    </section>
  );
}

function ApplicationBody({ application }: { application: Application }) {
  const { job, posting, brief, replies, history, proof } = application;
  return (
    <div className="jgrid pad">
      <div className="jmain stack">
        <JobHeader job={job} />
        <JobSection job={job} />
        <section className="card cardp stack">
          <h2 className="h">Posting</h2>
          <p>
            <a href={posting.url}>{posting.url}</a>
          </p>
          {posting.description !== null ? <PlainText value={posting.description} /> : null}
          {posting.salary !== null ? (
            <p className="small">
              Salary {text(posting.salary.min)}–{text(posting.salary.max)} {posting.salary.currency}
            </p>
          ) : null}
        </section>
        {brief !== null ? (
          <section className="card stack">
            <div className="cardp stack">
              <h2 className="h">{job.guided ? "Answer sheet" : "Brief"}</h2>
              {brief.factCheck !== null ? (
                <p className="small">Fact check {brief.factCheck.passed ? "passed" : "failed"}</p>
              ) : null}
              {brief.review !== null ? (
                <div className="stack">
                  <p className="small">Review {brief.review.verdict}</p>
                  {brief.review.findings.map((finding) => (
                    <p key={finding} className="small">
                      {finding}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="sheet">
              {brief.answers.map((answer) => {
                const unanswered = answer.required && answer.value === null;
                return (
                  <div key={answer.question} className="r">
                    <div className="q">
                      {answer.question}
                      {answer.required ? <span className="small"> Required</span> : null}
                    </div>
                    <div className="a">
                      {answer.value !== null ? (
                        <PlainText value={answer.value} />
                      ) : (
                        <span className={unanswered ? "unanswered" : "small"}>No answer yet</span>
                      )}
                      {answer.source !== null ? <div className="small">{answer.source}</div> : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}
        {brief !== null && brief.resume !== null ? (
          <section className="card cardp stack">
            <h2 className="h">Résumé</h2>
            {brief.resume.sections.map((section) => (
              <div key={section.name} className="stack">
                <div className="h">{section.name}</div>
                <div className="small">Original</div>
                <ol className="rlist">
                  {section.original.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ol>
                <div className="small">Tailored</div>
                <ol className="rlist">
                  {section.tailored.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ol>
              </div>
            ))}
          </section>
        ) : null}
        <section className="card cardp stack">
          <h2 className="h">Replies</h2>
          {replies.length === 0 ? <p className="small">No replies in this sample.</p> : null}
          {replies.map((reply) => (
            <article key={reply.id} className="stack">
              <div className="row wrap">
                <b>{text(reply.senderName)}</b> <span className="small">{reply.senderAddress}</span>
                <span className="small">{reply.receivedAt}</span>
              </div>
              <div className="small">{reply.subject}</div>
              <PlainText value={reply.body} />
            </article>
          ))}
        </section>
        <section className="card cardp stack">
          <h2 className="h">History</h2>
          {history.length === 0 ? <p className="small">No history in this sample.</p> : null}
          <div className="steps">
            {history.map((entry) => (
              <div key={`${entry.at}-${entry.by}-${entry.text}`}>
                <div>
                  <b>{entry.by}</b>
                  <div className="small">{entry.at}</div>
                  <PlainText value={entry.text} />
                  {entry.verdict !== null ? <div className="small">{entry.verdict}</div> : null}
                </div>
              </div>
            ))}
          </div>
        </section>
        {proof !== null ? (
          <section className="card cardp stack">
            <h2 className="h">Proof</h2>
            <p className="small">Checked {proof.checkedAt}</p>
            <table className="proof">
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">Approved</th>
                  <th scope="col">Read back</th>
                  <th scope="col">Match</th>
                </tr>
              </thead>
              <tbody>
                {proof.fields.map((field) => (
                  <tr key={field.label}>
                    <td>{field.label}</td>
                    <td>{text(field.approved)}</td>
                    <td>{text(field.readBack)}</td>
                    <td>{field.matches ? "Yes" : "No"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : null}
      </div>
    </div>
  );
}

export function ApplicationPage() {
  const { id } = useParams();
  if (id === undefined || id === "") {
    return (
      <div className="pad">
        <p>This job is not in the sample board.</p>
      </div>
    );
  }
  const view = applicationView(id);
  if (view.kind === "unknown") {
    return (
      <div className="pad stack">
        <JobsBack />
        <p>This job is not in the sample board.</p>
      </div>
    );
  }
  if (view.kind === "list-only") {
    return (
      <div className="jgrid pad">
        <div className="jmain stack">
          <JobHeader job={view.job} />
          <p className="note">{view.message}</p>
          <JobSection job={view.job} />
        </div>
      </div>
    );
  }
  return <ApplicationBody application={view.application} />;
}
