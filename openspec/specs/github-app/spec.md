# github-app Specification

## Purpose

Defines how a GitHub App posts for the factory in place of the developer's account: which app and where, what the factory checks about it, how its key and tokens are kept, and what the app's account can never do.

## Requirements

### Requirement: The app posts comments and replies
In the repos of an owner for which the developer configured an app, the factory SHALL post every comment, reply, verdict and notice with that app. In every other repo it SHALL post with the developer's token, as without any app.

#### Scenario: A question of triage
- **WHEN** an app is configured for `acme`, and triage asks a question on issue 12 of `github.com/acme/webshop`
- **THEN** the comment is by the app's account, and none is by the developer's

#### Scenario: A reply to a review
- **WHEN** a fix run answers a review comment there
- **THEN** the reply in its thread is by the app's account

#### Scenario: Two owners
- **WHEN** a ticket works on `github.com/acme/platform` and its submodule `github.com/ana/tools`, and an app is configured for `acme` only
- **THEN** comments in the first repo are by the app's account, and in the second by the developer's

#### Scenario: No app
- **WHEN** no app is configured
- **THEN** comments are posted under the developer's account, and no call for an app is made

### Requirement: Everything else stays under the developer's account
With an app, the factory SHALL still use the developer's token to read, push, open code pull requests, close pull requests and issues, delete branches and move statuses. A configured app SHALL NOT make the developer's token unnecessary.

#### Scenario: Escape: a code pull request
- **WHEN** an app is configured with `spec_pull_requests: true`, and a run opens a code pull request
- **THEN** its author is the developer, so that GitHub does not take the developer's own approval
- **AND** control: the spec pull request of the same ticket is by the app's account

### Requirement: No fallback to the developer's account
When the app cannot post, the factory SHALL post nothing, and the step SHALL fail and say why. It SHALL NOT post the text under the developer's account.

#### Scenario: Escape: a suspended app
- **WHEN** an owner of the organization suspended the app, and the factory is to post a comment
- **THEN** nothing is posted, and the message says that the app is suspended there
- **AND** control: with the app removed from the configuration, the comment is posted under the developer's account

#### Scenario: Not installed on the repo
- **WHEN** the app is installed on other repos of the owner only
- **THEN** nothing is posted, and the message names the repo and says to install the app there

### Requirement: Only an app with few rights is used
The factory SHALL ask GitHub what the app may do in the repo's installation. It SHALL refuse an app without write access to issues and pull requests, and one with any right beyond those and reading contents and metadata. The message SHALL name each right that is missing or too much.

#### Scenario: Escape: an app that may write code
- **WHEN** the configured app has "Contents: write"
- **THEN** it is not used, and the message names that right
- **AND** control: the same app without it posts the comment

#### Scenario: A right is missing
- **WHEN** the app may read pull requests only
- **THEN** it is not used, and the message says that it needs write access to pull requests

### Requirement: A token for one repo and what it needs
For each step that posts, the factory SHALL ask GitHub for a token of the app's that is limited to the repo and to writing issues and pull requests, also when the app is installed on more. It SHALL NOT keep the token after the step.

#### Scenario: Escape: another repo of the owner
- **WHEN** the app is installed on `github.com/acme/webshop` and `github.com/acme/api`, and a comment is posted in the first
- **THEN** the token used for it cannot post in the second
- **AND** control: a token asked for without that limit can

### Requirement: The key is kept in the credential store only
The factory SHALL read the app's private key from the credential store of the platform when a step needs it. The key and the app's tokens SHALL NOT be in the arguments of a program, in the state store, in a message or log, in Archon's environment or in a sandbox. They SHALL NOT be in a file of the factory, other than the key in the private file of the credential store on Linux.

#### Scenario: Escape: looking for them during a run
- **WHEN** a workflow's shell step prints its environment, and an agent looks through its sandbox
- **THEN** neither the key nor a token of the app's is there
- **AND** control: a value put into that environment for the test is found

#### Scenario: GitHub repeats the token
- **WHEN** GitHub refuses a call, and its answer repeats the app's token
- **THEN** the error of the factory does not show it

#### Scenario: Escape: a secret for tests
- **WHEN** a caller names a secret for a sandbox
- **THEN** no name leads to the key of an app, also not when the key is in a private file
- **AND** control: a secret stored for sandboxes is found by its name

### Requirement: A command stores the key
`wozka app-key <id> <file>` SHALL read the private key that GitHub gave the developer, ask GitHub with it which app it belongs to, and store it in the credential store of the platform only when that is the app with this id. It SHALL say the app's name, its owner, where the key is now and what is left to do. It SHALL NOT change or remove the file, and SHALL say that the developer should.

#### Scenario: Stored
- **WHEN** the developer runs `wozka app-key 123456 ~/Downloads/acme-wozka.pem` with the key of that app
- **THEN** the key is in the credential store, and the output names the app, the line for `config.yaml` when it is missing, and the file to remove

#### Scenario: The key of another app
- **WHEN** the key belongs to an app with another id
- **THEN** nothing is stored, and the message names the given id and says that the key may be of another app
- **AND** when GitHub answers with the id of another app, the message names both ids

#### Scenario: Not a private key
- **WHEN** the file is a certificate, a key of another kind, or a text
- **THEN** nothing is stored or sent, and the message says what is expected without showing the file's content

#### Scenario: Another key for the same app
- **WHEN** a key for the app is stored already and the developer gives a new one
- **THEN** the new one takes its place

### Requirement: The app goes to GitHub only
The factory SHALL send what it signs with the key, and the app's tokens, only over HTTPS to `api.github.com`. It SHALL NOT follow a redirect with them.

#### Scenario: Escape: a redirect
- **WHEN** GitHub's answer is a redirect to another server
- **THEN** that server gets no request
- **AND** control: the same call without the redirect is answered

### Requirement: The app's account decides nothing
A label, an assignment, a comment, a review or a reply made by the app's account SHALL NOT trigger a ticket, answer a question, approve, start a run or vouch for a text. This SHALL also hold for what the state store does not know as the factory's.

#### Scenario: Escape: the approval label
- **WHEN** the app's account adds the approval label to a spec pull request
- **THEN** no approval is recorded
- **AND** control: the same label added by the developer is an approval

#### Scenario: Escape: a comment after the state was lost
- **WHEN** the state store was lost, the ticket was triggered again, and a new comment of the app's is not known there
- **THEN** it is no event, and starts nothing
- **AND** control: the same comment by the developer is an event

#### Scenario: Escape: a review by the app
- **WHEN** GitHub lists a review by the app's account that the state store does not know, and says that the account has write access
- **THEN** it is no event
- **AND** control: the same review by a colleague with write access is an event

### Requirement: Problems with the app are explained
When GitHub refuses the app, the factory SHALL say whether no key is stored, GitHub does not take the key, the app is not installed on the repo, it is suspended, or a right is missing, and what to do about it. For a key that GitHub does not take it SHALL also name the computer's clock as a possible cause.

#### Scenario: No key
- **WHEN** an app is configured and the keychain has no key for it
- **THEN** the message shows the command that stores one

#### Scenario: A key that was deleted on GitHub
- **WHEN** GitHub answers that it cannot verify what the factory signed
- **THEN** the message says to store another key, and to check the clock

### Requirement: The app is documented
The documentation SHALL say how to make the app, which rights it needs, who can install it, that whoever has its key can write as the app in every repo it is installed on, and what `spec_pull_requests` means for reviews that a repo requires. It SHALL NOT claim more than was tried with the real GitHub.

#### Scenario: Reading the documentation
- **WHEN** the developer reads how to set up the app
- **THEN** each right is named as GitHub's page names it, and what was not tried is marked
