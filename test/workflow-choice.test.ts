// The choice of a workflow (spec workflow-choice), on plain data. End to end, against the stand-in GitHub: triage.test.ts.
import { describe, expect, test } from 'bun:test';
import { type ChoiceInput, choose, decide } from '../src/triage/choice.ts';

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
    expect(choose(input({ labels: by('bug'), rules, picked: 'trivial' }))).toEqual({ workflow: 'bugfix', by: 'rule', label: 'bug' });
    // The first rule whose label is there, and a label compared without regard to case, as GitHub does.
    const two = [{ label: 'docs', workflow: 'trivial' }, { label: 'Bug', workflow: 'bugfix' }];
    expect(choose(input({ labels: by('bug', 'docs'), rules: two }))).toEqual({ workflow: 'trivial', by: 'rule', label: 'docs' });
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
