// A factory that triages tickets of a Jira project with the repos `REPO` and `APP`, or only the first: the poller on the
// stand-in for Jira, and the engine on the others. For test/jira-triage.test.ts and test/jira-repos.test.ts. People as in
// test/stand-in-jira.ts: ana is the developer, rui is on the project's `people`, bob can edit issues, eve can only comment.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Engine, TriageRequest } from '../src/engine/engine.ts';
import { adfFingerprint } from '../src/jira/adf.ts';
import { Jira } from '../src/jira/api.ts';
import { newJiraMemory, readJira, type JiraReader } from '../src/poller/jira/read.ts';
import { readRecord } from '../src/poller/thread.ts';
import { isOwnComment } from '../src/state/comments.ts';
import { eventsOf } from '../src/state/events.ts';
import { jiraTicketOf } from '../src/state/jira.ts';
import type { Ref } from '../src/state/tickets.ts';
import type { TriageInput } from '../src/triage/input.ts';
import { triage, type TriageOptions } from '../src/triage/triage.ts';
import { APP, onStop, reposAt } from './repos-at.ts';
import { JIRA_TOKEN, standInJira } from './stand-in-jira.ts';
import { jiraConfig, SITE, textOf, writeConfig } from './ticket-at-jira.ts';
import { REPO } from './ticket-factory.ts';
import { ticketWorkflow } from './triage-at.ts';

/** `config` are more lines of the project's entry, such as its rules. */
export async function jiraTriageAt({ config = '', repos = [REPO, APP] }: { config?: string; repos?: readonly string[] } = {}) {
  const jira = await standInJira({ site: SITE });
  onStop(jira);
  const at = await reposAt({ jiraTokens: async () => JIRA_TOKEN, jiraAddress: jira.address });
  at.workflow('bugfix', ticketWorkflow('bugfix', 'Use this when something that worked is broken.'));
  at.workflow('story', ticketWorkflow('story', 'Use this for new work.'));
  at.workflow('trivial', ticketWorkflow('trivial', 'Use this for a change of one line.'));
  const configure = (more: string) => writeConfig(at.layout.config, jiraConfig(more, { repos }));
  configure(config);
  const reader: JiraReader = {
    site: SITE, project: 'PLAT', repos, store: at.store, layout: at.layout, jira: new Jira({ site: SITE, email: jira.email, tokens: async () => JIRA_TOKEN, address: jira.address }),
    who: { developer: jira.people.get('ana')!.id, people: new Set([jira.people.get('rui')!.id]) }, labels: { trigger: 'wozka', approved: 'approved', mode: 'label' },
    informs: { inform: undefined, roleMembers: new Set() }, gitHubOf: () => undefined, memory: newJiraMemory(), say: () => {},
  };
  await readJira(reader);
  const said: string[] = [];
  /** The workflows of the latest triage, by the names of their files. */
  let offered: string[] = [];
  const engine: Engine = {
    start: request => {
      const wanted = request.triage;
      if (wanted?.prepare === undefined) return at.engine.start(request);
      const { prepare } = wanted;
      return at.engine.start({
        ...(request as TriageRequest), triage: { ...wanted, prepare: place => {
          offered = readdirSync(join(place.source, '.archon', 'workflows')).map(file => file.replace('.yaml', ''));
          return prepare(place);
        } },
      });
    },
    cancel: ticket => at.engine.cancel(ticket),
    status: ticket => at.engine.status(ticket),
    forget: folders => at.engine.forget(folders),
  };
  const options: TriageOptions = { ...at.options, engine, say: line => said.push(line) };
  /** What the agent does. The input and the files it sees are kept among the marks. */
  const agent = (script: string) => at.step('triage', `cp ../input/triage.json "${at.mark('input')}"; ls * > "${at.mark('files')}"; ${script}`);
  const answers = (form: object, why = 'It fits.') => agent(`printf '%s' '${why}' > ../answer/why.md; printf '%s' '${JSON.stringify(form)}' > ../answer/answer.json`);
  return {
    ...at, jira, said, options, configure, agent,
    offered: () => offered,
    answerWith: (workflow: string | null, repo?: string, why?: string) => answers({ workflow, why: 'why.md', ...(repo !== undefined && { repo }) }, why),
    ask: (questions: string) => agent(`printf '%s' '${questions}' > ../answer/questions.md; echo '{"questions":"questions.md"}' > ../answer/answer.json`),
    /** An issue by bob, not triggered yet. */
    issue: (fields: Parameters<typeof jira.act.create>[0] = {}): Ref => ({ tracker: SITE, key: jira.act.create({ project: 'PLAT', by: 'bob', summary: 'Cart total wrong', description: 'The total is off by one.', type: 'Bug', components: ['Cart'], ...fields }).key }),
    pass: () => readJira(reader),
    /** A pass of the poller, then a triage of the ticket's newest new event, covering the others, as the dispatcher does. */
    triageOf: async (ref: Ref) => {
      await readJira(reader);
      const waiting = eventsOf(at.store, ref).filter(({ state }) => state === 'new');
      if (waiting.length === 0) return undefined;
      return await triage(options, waiting.at(-1)!, { covers: waiting.slice(0, -1).map(({ id }) => id) });
    },
    /** The factory's comments on an issue: those it knows as its own. */
    comments: (ref: Ref) => jira.comments.filter(({ id, issue, body }) => issue === jira.issue(ref.key).id && isOwnComment(at.store, ref, { id: `comment-${id}`, fingerprint: adfFingerprint(body) })).map(({ body }) => textOf(body)),
    input: () => JSON.parse(readFileSync(at.mark('input'), 'utf8')) as TriageInput,
    files: () => readFileSync(at.mark('files'), 'utf8'),
    repo: (ref: Ref) => jiraTicketOf(at.store, ref)?.repo,
    record: (ref: Ref) => readRecord(options, ref)!,
  };
}
export type JiraTriageAt = Awaited<ReturnType<typeof jiraTriageAt>>;
