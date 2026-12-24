import { runSbx } from './sbx.ts';

/**
 * How every sandbox of the factory is made. `**` closes every site and address, the host included, also
 * for what the machine or a kit allows. It does not stop the lookup of a name that some rule allows.
 * sbx hands the SSH agent of whoever makes a sandbox to it, which is why `runSbx` passes none on.
 */
export const SANDBOX_DEFAULTS: readonly string[] = ['--skills', 'off', '--static-mcp', 'none', '--deny-network', '**'];

/** A default that cannot be had on this machine. */
export interface DefaultProblem {
  reason: string;
  /** What solves it. Each changes sbx for the whole machine, so the factory only shows them. */
  commands: string[];
}

export interface MachineDefaults {
  /** While there is one, no sandbox for a ticket may be made. */
  problems: DefaultProblem[];
  /** The patterns of names that a program in any sandbox can look up, and so use to carry data out. */
  openNames: string[];
}

/** A network rule of sbx. */
export interface Rule {
  id: string;
  scope: string;
  type: string;
  allows: boolean;
  resources: string[];
  active: boolean;
  actions: string[];
  /** The HTTP methods it is about, when it is not about every connection. */
  methods?: string[];
  /** With methods: it is about every path of the site, or about those of the pattern `path`. False for a form that is not known. */
  whole: boolean;
  path?: string;
  editable: boolean;
  /** One of the developer's own, not one of an organization. */
  local: boolean;
}

/**
 * The rules that apply to one sandbox, those of the machine included. Throws when one has a form the
 * factory does not know.
 */
export async function rulesOf(program: string, sandbox: string): Promise<Rule[]> {
  return (await listRules(program, sandbox)).map(entry => {
    const rule = parseRule(entry);
    if (rule === undefined) throw new Error(`sbx lists a rule in a form the factory does not know: ${JSON.stringify(entry).slice(0, 300)}`);
    return rule;
  });
}

/** Reads what the machine's rules and settings mean for the defaults. Changes nothing. Expects sbx to be ready. */
export async function readMachineDefaults(program: string): Promise<MachineDefaults> {
  const problems: DefaultProblem[] = [];
  const openNames: string[] = [];
  try {
    for (const entry of await listRules(program)) {
      if (String(entry.scope).startsWith('sandbox:')) continue;
      const rule = parseRule(entry);
      if (rule === undefined) throw new Error(`It lists a rule as ${JSON.stringify(entry).slice(0, 300)}`);
      if (!rule.allows || !rule.active) continue;
      const everySite = rule.resources.find(isEverySite);
      if (everySite !== undefined) problems.push(everySiteProblem(rule, everySite));
      else openNames.push(...rule.resources.filter(hasWildcard));
    }
  } catch (error) {
    problems.push({ reason: `sbx did not describe its network rules in a known form. ${(error as Error).message}`, commands: [] });
  }
  try {
    const settings = await readSettings(program);
    const value = (key: string) => {
      if (!settings.has(key)) throw new Error(`It has no setting "${key}".`);
      return settings.get(key);
    };
    if (value('telemetry.disabled') !== true) {
      problems.push({
        reason: `The telemetry of sbx's service is on. ${RESTART}`,
        commands: ['sbx settings set telemetry.disabled true', 'sbx daemon restart'],
      });
    }
    if (value('ssh.agentForwardingEnabled') !== false && value('ssh.agentSocketPath') !== '') {
      problems.push({
        reason: `The setting ssh.agentSocketPath gives every sandbox an SSH agent. ${RESTART}`,
        commands: ['sbx settings unset ssh.agentSocketPath', 'sbx daemon restart'],
      });
    }
  } catch (error) {
    problems.push({ reason: `sbx did not describe its settings in a known form. ${(error as Error).message}`, commands: [] });
  }
  return { problems, openNames: [...new Set(openNames)] };
}

/**
 * Throws unless sbx lists the block of SANDBOX_DEFAULTS for this sandbox, in force for all traffic. Rules
 * it does not know make no difference: a block wins from every other rule.
 */
export async function confirmBlock(program: string, sandbox: string): Promise<void> {
  const blocked = (await listRules(program, sandbox)).map(parseRule).some(
    rule =>
      rule?.scope === `sandbox:${sandbox}` && rule.type === 'network' && !rule.allows && rule.active && rule.resources.includes('**') &&
      ['net:connect:tcp', 'net:connect:udp'].every(action => rule.actions.includes(action))
  );
  if (!blocked) throw new Error('sbx does not list the block that the sandbox was made with.');
}

/** sbx shows the saved value of a setting, also while its service still uses the one from before. */
const RESTART = 'The change works only after the restart, which stops running sandboxes. The factory cannot see when it is missing.';

/** What to tell the user after installing or updating, one entry per warning. */
export function defaultsWarnings({ problems, openNames }: MachineDefaults): string[] {
  const warnings: string[] = [];
  if (problems.length > 0) {
    const list = problems.map(({ reason, commands }) => [`  - ${reason}`, ...commands.map(command => `      ${command}`)].join('\n'));
    const scope = problems.some(({ commands }) => commands.length > 0) ? ' The commands also affect your own sandboxes.' : '';
    warnings.push(`Warning: sandboxes for tickets will not start on this machine.${scope}\n${list.join('\n')}`);
  }
  if (openNames.length > 0) {
    const more = openNames.length > 5 ? ` and ${openNames.length - 5} more` : '';
    warnings.push(
      `Warning: your sbx rules allow names with a wildcard: ${openNames.slice(0, 5).join(', ')}${more}. A program in a sandbox of the factory ` +
        'cannot connect to them, but it can look such names up, and a name can carry data out. Nothing has to be changed.'
    );
  }
  return warnings;
}

function everySiteProblem({ id, editable, local }: Rule, pattern: string): DefaultProblem {
  const reason = `An sbx rule allows every site (${pattern}). A program in a sandbox could then look up any name, which can carry data out.`;
  if (!local) {
    return { reason: `${reason} It is not one of your own rules, so whoever manages the sbx policy of your organization has to change it.`, commands: [] };
  }
  if (editable && /^[\w-]+$/.test(id)) return { reason, commands: [`sbx policy rm network --id ${id}`] };
  return {
    reason: `${reason} It cannot be removed by itself. A reset removes all your sbx rules and stops running sandboxes.`,
    commands: ['sbx policy reset', 'sbx policy init balanced'],
  };
}

/** The part of a pattern before its port. An IPv6 address is in brackets when it has one. */
const nameIn = (pattern: string) => pattern.replace(/:(\d+|\*)$/, '');
const isEverySite = (pattern: string) => /^[*.?]+$/.test(nameIn(pattern));
/** Addresses and ranges have none of these, apart from the brackets around IPv6. */
const hasWildcard = (pattern: string) => /[*?]|\[[^\]:]*\]/.test(nameIn(pattern));

/** The rules for the network, as sbx gives them: of the machine and all sandboxes, or those that apply to one sandbox. */
async function listRules(program: string, sandbox?: string): Promise<Record<string, unknown>[]> {
  const args = ['policy', 'ls', ...(sandbox === undefined ? [] : [sandbox]), '--json'];
  const { rules } = (await answerOf(program, args)) as { rules?: unknown };
  return listOf(rules).filter(rule => !String(rule.resource_type).startsWith('filesystem:'));
}

/** Undefined when the rule has a form the factory does not know. */
function parseRule(rule: Record<string, unknown>): Rule | undefined {
  const { id, scope, resource_type: type, decision, resources, status, actions, editable, origin, methods, http_targets: targets = [] } = rule;
  const known =
    typeof scope === 'string' && typeof type === 'string' && typeof status === 'string' && isTexts(resources) && isTexts(actions) &&
    (methods === undefined || isTexts(methods)) && (decision === 'allow' || decision === 'deny');
  if (!known) return undefined;
  const allows = decision === 'allow';
  // An unknown status counts against the factory: an allowing rule as active, a block as not.
  const active = allows ? !status.startsWith('inactive') : status === 'active';
  const path = pathOf(targets);
  return { id: String(id), scope, type, allows, resources, active, actions, ...(methods !== undefined && { methods }), whole: path !== undefined, ...(path !== undefined && path !== EVERY_PATH && { path }), editable: editable === true, local: origin === 'local' };
}

async function readSettings(program: string): Promise<Map<string, unknown>> {
  return new Map(listOf(await answerOf(program, ['settings', 'ls', '--json'])).map(({ key, value }) => [String(key), value]));
}

async function answerOf(program: string, args: string[]): Promise<unknown> {
  const { code, stdout, stderr } = await runSbx(program, args);
  if (code !== 0) throw new Error(`It said: ${stderr.trim().slice(0, 300)}`);
  return JSON.parse(stdout) ?? {};
}

function listOf(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.some(entry => typeof entry !== 'object' || entry === null)) throw new Error('It gave no list.');
  return value as Record<string, unknown>[];
}

const EVERY_PATH = '/**';

/** The one path of the targets of a rule with methods. Undefined when they have several, or something else the factory does not know. */
function pathOf(targets: unknown): string | undefined {
  if (!Array.isArray(targets)) return undefined;
  const paths = new Set(targets.map(target => (Object.keys(target as object).every(key => key === 'host' || key === 'path') ? ((target as { path?: unknown }).path ?? EVERY_PATH) : undefined)));
  if (paths.size === 0) return EVERY_PATH;
  const [path] = paths;
  return paths.size === 1 && typeof path === 'string' ? path : undefined;
}

const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === 'string');
