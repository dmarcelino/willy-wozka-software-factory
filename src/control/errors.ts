import { shorten } from '../archon.ts';
import { UsageError } from '../cli/command.ts';
import { ConfigError } from '../config/machine.ts';
import { GitError } from '../git.ts';
import { GitHubError } from '../github/api.ts';
import { NotApproved } from '../guard/guard.ts';
import { UnknownPerson } from '../jira/people.ts';
import { JiraError } from '../jira/api.ts';
import { BusyError } from '../lock.ts';
import { TicketBusy } from '../sandbox/ticket-sandbox.ts';
import { Paused } from '../state/breaker.ts';
import { StoreUnusable } from '../state/store.ts';
import { Told } from '../told.ts';
import { visible } from '../visible.ts';
import { CommitGone } from '../worktree/clone.ts';

// What a session on the developer's machine may read of an error: design decision D6 of mcp-server-and-commands. A
// person outside can write the text that GitHub, Jira, git or a repo gives, so a session never gets it.

/** Errors whose text the factory wrote. A class that is not here is not shown. */
const OWN = [Told, UsageError, ConfigError, BusyError, StoreUnusable, Paused, TicketBusy, CommitGone, UnknownPerson];

const MAX = 2_000;
const TERMINAL = 'Run the command in a terminal to see the whole message.';

/** An error in words that hold no text of others. An error of a class this does not know says only that there was one. */
export function safeMessage(error: unknown): string {
  return shorten(withoutAddresses(visible(messageOf(error))), MAX);
}

function messageOf(error: unknown): string {
  if (OWN.some(Known => error instanceof Known)) return (error as Error).message;
  if (error instanceof GitHubError || error instanceof JiraError) {
    const where = error instanceof JiraError ? 'Jira' : 'GitHub';
    // Never sent, so nothing of the other side is in it: the token is missing, or the site asked to wait.
    if (!error.sent) return error.message;
    const answer = error.waitUntil !== undefined ? `${where} asked to wait until ${new Date(error.waitUntil).toISOString()}` : error.status !== undefined ? `${where} answered ${error.status}` : `there was no usable answer from ${where}`;
    return `${error.operation ?? `A call to ${where}`} failed: ${answer}. ${TERMINAL}`;
  }
  if (error instanceof GitError) return `${error.operation} failed${error.code === undefined ? '' : ` with exit code ${error.code}`}. ${TERMINAL}`;
  // Its message names the files, which people outside can have named.
  if (error instanceof NotApproved) {
    return [error, ...(error.others ?? [])]
      .map(({ repo, command }) => `${repo} has files that could act on this machine, and the developer has not approved them.${command === undefined ? '' : ` They can see and approve them with: ${command}`}`)
      .join('\n');
  }
  return `It failed for another reason. ${TERMINAL}`;
}

/** The configuration has the addresses of people, and a message about a mistake can repeat one. */
export const withoutAddresses = (text: string): string => text.replace(/(?:\\?"[^"\s]*"|[^\s@`"<>(),:;]+)@[^\s@`"'<>(),;]+/g, '(an email address)');
