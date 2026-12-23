// A factory with the poller, the engine on the stand-ins and triage: for test/triage.test.ts and the dispatch tests.
// The stand-in Archon runs `steps/triage` in the place of the agent, in the triage's copy. rui is on the project's `people`.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ArchonEngineOptions } from '../src/engine/archon-engine.ts';
import type { Engine, TriageRequest } from '../src/engine/engine.ts';
import { commentFingerprint, GitHub } from '../src/github/api.ts';
import { newMemory, readRepo, type RepoReader } from '../src/poller/read.ts';
import { isOwnComment } from '../src/state/comments.ts';
import { eventsOf } from '../src/state/events.ts';
import type { Ref } from '../src/state/tickets.ts';
import type { TriageInput } from '../src/triage/input.ts';
import { triage, type TriageOptions } from '../src/triage/triage.ts';
import { engineAt } from './engine-at.ts';
import { TOKEN } from './stand-in-github.ts';
import { REPO } from './ticket-factory.ts';

export const until = async (done: () => boolean, ms = 30_000) => {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error('It did not come to that');
    await Bun.sleep(50);
  }
};

export const ticketWorkflow = (name: string, description: string) => `name: ${name}\ndescription: ${description}\ntags: [ticket]\nnodes:\n  - id: work\n    bash: echo\n`;
export const RULE_BUG = '    triage:\n      rules:\n        - when: { label: bug }\n          workflow: bugfix\n';

/** A factory with workflows that can be chosen, the poller, and triage. */
export async function triageAt(config = '', more: Partial<ArchonEngineOptions> = {}) {
  const at = await engineAt(more);
  at.workflow('bugfix', ticketWorkflow('bugfix', 'Use this when something that worked is broken.'));
  at.workflow('story', ticketWorkflow('story', 'Use this for new work.'));
  at.workflow('trivial', ticketWorkflow('trivial', 'Use this for a change of one line.'));
  at.workflow('reviewer', 'name: reviewer\ndescription: A worker.\nnodes:\n  - id: work\n    bash: echo\n');
  at.config(config);
  const rui = at.gitHub.person('rui-acme');
  const said: string[] = [];
  // What the poller said.
  const polled: string[] = [];
  const reader: RepoReader = {
    repo: REPO, gitHub: new GitHub({ repo: REPO, tokens: async () => TOKEN, address: at.gitHub.address }), store: at.store, layout: at.layout,
    who: { developer: at.gitHub.people.get('ana')!.id, people: new Set([rui.id]) }, labels: { trigger: 'wozka', approved: 'approved', mode: 'label' }, memory: newMemory(), say: line => void polled.push(line),
  };
  await readRepo(reader);
  // What the engine was asked, to see the folder of the run.
  const sources: string[] = [];
  const engine: Engine = {
    start: request => {
      const { triage: wanted } = request;
      if (wanted?.prepare === undefined) return at.engine.start(request);
      const prepare = wanted.prepare;
      return at.engine.start({
        ...(request as TriageRequest), triage: { ...wanted, prepare: place => {
          sources.push(readFileSync(join(place.source, '.archon', 'workflows', 'triage.yaml'), 'utf8'));
          return prepare(place);
        } },
      });
    },
    cancel: ticket => at.engine.cancel(ticket),
    status: ticket => at.engine.status(ticket),
    forget: folders => at.engine.forget(folders),
  };
  const options: TriageOptions = { ...at.options, engine, say: line => said.push(line) };
  /** What the agent does: the input is kept as `input` among the marks, and `script` answers. */
  const agent = (script: string) => at.step('triage', `cp ../input/triage.json "${at.mark('input')}"; ${script}`);
  const answerWith = (workflow: string | null, why = 'It fits.') => agent(`printf '%s' '${why}' > ../answer/why.md; echo '{"workflow":${workflow === null ? 'null' : `"${workflow}"`},"why":"why.md"}' > ../answer/answer.json`);
  const ask = (questions: string) => agent(`printf '%s' '${questions}' > ../answer/questions.md; echo '{"questions":"questions.md"}' > ../answer/answer.json`);
  const issue = (title = 'Cart total wrong') => {
    const made = at.gitHub.act.issue({ title, body: 'The total is off by one.', by: 'bob' });
    return { number: made.number, ref: { tracker: REPO, key: String(made.number) } as Ref };
  };
  /** A pass of the poller, then a triage of the ticket's newest new event, covering the others, as the dispatcher does. */
  const triageOf = async (ref: Ref) => {
    await readRepo(reader);
    const waiting = eventsOf(at.store, ref).filter(event => event.state === 'new');
    if (waiting.length === 0) return undefined;
    return await triage(options, waiting.at(-1)!, { covers: waiting.slice(0, -1).map(({ id }) => id) });
  };
  /** The factory's comments on an issue: those it knows as its own. */
  const comments = (number: number) =>
    at.gitHub.comments
      .filter(comment => comment.number === number && isOwnComment(at.store, { tracker: REPO, key: String(number) }, { id: `comment-${comment.id}`, fingerprint: commentFingerprint(comment.body) }))
      .map(({ body }) => body);
  const input = () => JSON.parse(readFileSync(at.mark('input'), 'utf8')) as TriageInput;
  return { ...at, engineOptions: at.options, said, polled, sources, options, agent, answerWith, ask, issue, triageOf, comments, input, pass: () => readRepo(reader) };
}
export type TriageAt = Awaited<ReturnType<typeof triageAt>>;
