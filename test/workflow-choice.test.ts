// The choice of a workflow (spec workflow-choice), on plain data. End to end, against the stand-in GitHub: triage.test.ts.
import { describe, expect, test } from 'bun:test';
import type { TriageRule } from '../src/config/machine.ts';
import { type ChoiceInput, choose, decide, repoOfRules } from '../src/triage/choice.ts';
import { chosenComment } from '../src/triage/notices.ts';

const LISTED = ['bugfix', 'story', 'trivial'];
/** The developer, or a person on the project's `people`, added it. */
const by = (...names: string[]) => names.map(name => ({ name, byStarter: true }));
/** Someone who cannot start work added it. */
const byOther = (...names: string[]) => names.map(name => ({ name, byStarter: false }));
const input = (more: Partial<ChoiceInput>): ChoiceInput => ({ labels: [], trigger: 'wozka', rules: [], listed: LISTED, fallback: 'story', ...more });

describe('the layers of the choice', () => {
  test('a forcing label wins over triage\'s pick', () => {
    expect(choose(input({ labels: by('wozka', 'wozka:bugfix'), picked: 'story' }))).toEqual({ workflow: 'bugfix', by: 'label', label: 'wozka:bugfix' });
  });

  test('a rule, when no forcing label is there, wins over triage\'s pick', () => {
    const rules = [{ label: 'bug', workflow: 'bugfix' }];
    expect(choose(input({ labels: by('bug'), rules, picked: 'trivial' }))).toEqual({ workflow: 'bugfix', by: 'rule', label: 'bug', property: 'label' });
    // The first rule whose label is there, and a label compared without regard to case, as GitHub does.
    const two = [{ label: 'docs', workflow: 'trivial' }, { label: 'Bug', workflow: 'bugfix' }];
    expect(choose(input({ labels: by('bug', 'docs'), rules: two }))).toEqual({ workflow: 'trivial', by: 'rule', label: 'docs', property: 'label' });
  });

  test('a forcing label wins over a rule', () => {
    expect(choose(input({ labels: by('bug', 'wozka:trivial'), rules: [{ label: 'bug', workflow: 'bugfix' }] }))).toMatchObject({ workflow: 'trivial', by: 'label' });
  });

  test('triage picks, when no label and no rule applies', () => {
    expect(choose(input({ labels: by('ui'), rules: [{ label: 'bug', workflow: 'bugfix' }], picked: 'trivial' }))).toEqual({ workflow: 'trivial', by: 'triage' });
  });

  test('nothing fits: the project\'s default, story unless it names another', () => {
    expect(choose(input({ picked: null }))).toEqual({ workflow: 'story', by: 'default' });
    expect(choose(input({ picked: null, fallback: 'bugfix' }))).toEqual({ workflow: 'bugfix', by: 'default' });
  });

  test('before triage answers, only a label or a rule decides', () => {
    expect(decide(input({ labels: by('wozka:bugfix') }))).toMatchObject({ workflow: 'bugfix', by: 'label' });
    expect(decide(input({ labels: by('bug'), rules: [{ label: 'bug', workflow: 'bugfix' }] }))).toMatchObject({ workflow: 'bugfix', by: 'rule' });
    expect(decide(input({ labels: by('ui') }))).toBeUndefined();
  });
});

describe('a forcing label is the trigger label, a colon, and the workflow', () => {
  test('another trigger label', () => {
    expect(choose(input({ trigger: 'ana-bot', labels: by('ana-bot:bugfix') }))).toMatchObject({ workflow: 'bugfix', by: 'label' });
    // The other trigger label's form forces nothing here.
    expect(choose(input({ trigger: 'ana-bot', labels: by('wozka:bugfix'), picked: 'trivial' }))).toMatchObject({ workflow: 'trivial', by: 'triage' });
  });

  test('two forcing labels: failed, with both named', () => {
    expect(choose(input({ labels: by('wozka:bugfix', 'wozka:story') }))).toEqual({ failed: 'labels', labels: ['wozka:bugfix', 'wozka:story'] });
  });

  test('a workflow that cannot be chosen: failed, with the workflows that can be', () => {
    expect(choose(input({ labels: by('wozka:nothing') }))).toEqual({ failed: 'not-listed', workflow: 'nothing', by: 'label', label: 'wozka:nothing', listed: LISTED });
    // A worker without the tag `ticket` is not on the list either, and neither is a pick or a default that is not.
    expect(choose(input({ labels: by('wozka:reviewer') }))).toMatchObject({ failed: 'not-listed', workflow: 'reviewer' });
    expect(choose(input({ picked: 'reviewer' }))).toMatchObject({ failed: 'not-listed', by: 'triage' });
    expect(choose(input({ fallback: 'gone' }))).toMatchObject({ failed: 'not-listed', by: 'default', listed: LISTED });
  });

  test('the trigger label alone, or with nothing after the colon, forces nothing', () => {
    expect(choose(input({ labels: by('wozka', 'wozka:') }))).toEqual({ workflow: 'story', by: 'default' });
  });
});

describe('only labels added by someone who can start work count', () => {
  test('escape: a forcing label by someone else is not forced', () => {
    expect(choose(input({ labels: [...by('wozka'), ...byOther('wozka:trivial')], picked: 'story' }))).toEqual({ workflow: 'story', by: 'triage' });
  });

  test('control: the same label by the developer is', () => {
    expect(choose(input({ labels: by('wozka', 'wozka:trivial'), picked: 'story' }))).toMatchObject({ workflow: 'trivial', by: 'label' });
  });

  test('escape: a rule\'s label by someone else does not apply', () => {
    expect(choose(input({ labels: byOther('bug'), rules: [{ label: 'bug', workflow: 'bugfix' }], picked: 'trivial' }))).toEqual({ workflow: 'trivial', by: 'triage' });
  });

  test('control: the rule\'s label by a listed person applies', () => {
    expect(choose(input({ labels: by('bug'), rules: [{ label: 'bug', workflow: 'bugfix' }], picked: 'trivial' }))).toMatchObject({ workflow: 'bugfix', by: 'rule' });
  });

  test('a forcing label by someone else beside one by the developer is no second label', () => {
    expect(choose(input({ labels: [...by('wozka:bugfix'), ...byOther('wozka:story')] }))).toMatchObject({ workflow: 'bugfix', by: 'label' });
  });
});

describe('rules on issue types and components', () => {
  const onType: TriageRule[] = [{ jiraType: 'Bug', workflow: 'bugfix' }];
  const onComponent: TriageRule[] = [{ component: 'Docs', workflow: 'trivial' }];
  /** What the comment on the ticket says about the choice. */
  const told = (more: Partial<ChoiceInput>) => {
    const choice = choose(input(more));
    if ('failed' in choice) throw new Error('It failed');
    return chosenComment(choice.workflow, choice.by, choice);
  };

  test('a rule on an issue type: chosen, and the comment says that the issue type chose it', () => {
    expect(choose(input({ type: 'Bug', rules: onType, picked: 'story' }))).toEqual({ workflow: 'bugfix', by: 'rule', label: 'Bug', property: 'jira_type' });
    expect(told({ type: 'Bug', rules: onType })).toBe("The factory starts on this ticket with the workflow `bugfix`, because the project's rule for the issue type `Bug` chooses it.");
    expect(told({ components: ['Docs'], rules: onComponent })).toContain("because the project's rule for the component `Docs` chooses it.");
    // A label's text is as before.
    expect(told({ labels: by('bug'), rules: [{ label: 'bug', workflow: 'bugfix' }] })).toContain("because the project's rule for the label `bug` chooses it.");
  });

  test('names are compared without regard to case, and as a whole', () => {
    expect(decide(input({ type: 'bug', rules: onType }))).toMatchObject({ workflow: 'bugfix' });
    expect(decide(input({ components: ['Shop', 'DOCS'], rules: onComponent }))).toMatchObject({ workflow: 'trivial', property: 'component' });
    expect(decide(input({ type: 'Bug report', components: ['Documents'], rules: [...onType, ...onComponent] }))).toBeUndefined();
  });

  test('a forcing label wins over a rule on a type, and the first rule wins', () => {
    expect(choose(input({ labels: by('wozka:story'), type: 'Bug', rules: onType }))).toEqual({ workflow: 'story', by: 'label', label: 'wozka:story' });
    expect(choose(input({ type: 'Bug', components: ['Docs'], rules: [...onComponent, ...onType] }))).toMatchObject({ workflow: 'trivial' });
  });

  test('a label is no issue type and no component', () => {
    expect(decide(input({ labels: by('Bug', 'Docs'), rules: [...onType, ...onComponent] }))).toBeUndefined();
    expect(decide(input({ type: 'bug', components: ['bug'], rules: [{ label: 'bug', workflow: 'bugfix' }] }))).toBeUndefined();
  });

  test('a rule on a type that names a workflow which cannot be chosen fails, with what chose it', () => {
    expect(choose(input({ type: 'Bug', rules: [{ jiraType: 'Bug', workflow: 'gone' }] }))).toEqual({ failed: 'not-listed', workflow: 'gone', by: 'rule', label: 'Bug', property: 'jira_type', listed: LISTED });
  });

  test('escape: a type set by someone else after the trigger', () => {
    // The issue is a "Task" in Jira now. The record holds the type as someone who can start work vouched for it.
    const issue = { type: 'Task' };
    const rules: TriageRule[] = [{ jiraType: 'Task', workflow: 'trivial' }];
    const changedAfter = { type: 'Story' };
    expect(choose(input({ ...changedAfter, rules, picked: 'story' }))).toEqual({ workflow: 'story', by: 'triage' });
    // Control: the issue as it is now, without the record, would get the other workflow. So does one that was a "Task" at the trigger.
    expect(choose(input({ ...issue, rules, picked: 'story' }))).toMatchObject({ workflow: 'trivial', by: 'rule' });
  });

  test('a GitHub issue of the same project: a rule on a component does not apply, and one on a label does', () => {
    const rules: TriageRule[] = [...onType, ...onComponent, { label: 'bug', workflow: 'bugfix' }];
    expect(choose(input({ labels: by('bug'), rules }))).toEqual({ workflow: 'bugfix', by: 'rule', label: 'bug', property: 'label' });
    expect(choose(input({ labels: by('ui'), rules }))).toEqual({ workflow: 'story', by: 'default' });
  });

  test('escape: a forcing label in Jira by someone else', () => {
    const ticket = { type: 'Story', components: ['Shop'], picked: 'story' };
    expect(choose(input({ ...ticket, labels: [...by('wozka'), ...byOther('wozka:trivial')] }))).toEqual({ workflow: 'story', by: 'triage' });
    // Control: the same label added by the developer forces it.
    expect(choose(input({ ...ticket, labels: by('wozka', 'wozka:trivial') }))).toEqual({ workflow: 'trivial', by: 'label', label: 'wozka:trivial' });
  });
});

describe('the repo a rule chooses', () => {
  const API = 'github.com/acme/api';
  const APP = 'github.com/acme/app';

  test('one rule for both', () => {
    const rules: TriageRule[] = [{ jiraType: 'Bug', repo: API, workflow: 'bugfix' }, { jiraType: 'Bug', repo: APP, workflow: 'story' }];
    expect(repoOfRules({ labels: [], type: 'Bug', rules })).toBe(API);
    expect(decide(input({ type: 'Bug', rules }))).toMatchObject({ workflow: 'bugfix' });
  });

  test('two rules: the repo from the first and the workflow from the second', () => {
    const rules: TriageRule[] = [{ component: 'Shop app', repo: APP }, { jiraType: 'Bug', workflow: 'bugfix' }];
    const ticket = { labels: [], type: 'Bug', components: ['Shop app'] };
    expect(repoOfRules({ ...ticket, rules })).toBe(APP);
    expect(decide(input({ ...ticket, rules }))).toMatchObject({ workflow: 'bugfix', label: 'Bug', property: 'jira_type' });
    // And the other way round: a rule for the workflow only is skipped for the repo.
    expect(repoOfRules({ ...ticket, rules: [...rules].reverse() })).toBe(APP);
  });

  test('no rule for a repo applies: none is chosen', () => {
    expect(repoOfRules({ labels: by('ui'), type: 'Story', components: ['Shop'], rules: [{ component: 'Shop app', repo: APP }, { component: 'Shop', workflow: 'story' }] })).toBeUndefined();
    expect(repoOfRules({ labels: [], rules: [] })).toBeUndefined();
  });

  test('escape: a label by someone else chooses no repo', () => {
    const rules: TriageRule[] = [{ label: 'app', repo: APP }];
    expect(repoOfRules({ labels: byOther('app'), rules })).toBeUndefined();
    // Control: by someone who can start work, it does.
    expect(repoOfRules({ labels: by('App'), rules })).toBe(APP);
  });
});
