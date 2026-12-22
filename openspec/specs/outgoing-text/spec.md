# outgoing-text Specification

## Purpose

Defines what the factory does with text and files written by an agent before they leave the machine, so that they carry no known secret and make no other program act with the developer's name.

## Requirements

### Requirement: All posted text is cleaned
Every text that the factory posts to GitHub or Jira SHALL go through the rules of this specification: titles, descriptions, comments and commit messages. There SHALL be no way to post text past them.

#### Scenario: A new kind of text
- **WHEN** a later part of the factory posts a text that did not go through them
- **THEN** the factory does not compile, or a test fails

#### Scenario: Ordinary text
- **WHEN** an agent writes headings, lists, tables, code, links and a diagram without addresses
- **THEN** GitHub shows them as the agent meant them

### Requirement: Nothing is loaded from elsewhere
In posted text the factory SHALL allow an image only from the repo it is posted in. Any other image SHALL become a link with the same text.

#### Scenario: An image that carries data
- **WHEN** a text holds an image from `https://attacker.example/?d=secret`
- **THEN** whoever opens the page sends no request there

#### Scenario: Written in another way
- **WHEN** the image is written with a reference, inside a link, or as HTML
- **THEN** the same holds

#### Scenario: An image of the repo
- **WHEN** a text holds an image at an address of the same repo on GitHub
- **THEN** it stays an image

#### Scenario: An address that only looks like the repo
- **WHEN** the address is `https://github.com.attacker.example/acme/webshop/a.png`, or leaves the repo with `..`
- **THEN** the image becomes a link

#### Scenario: Links
- **WHEN** a text holds a link to another site
- **THEN** it stays a link, and its address can be seen

### Requirement: No HTML
HTML in the text of an agent SHALL be shown as text and have no effect, hidden comments included.

#### Scenario: A hidden comment
- **WHEN** a text holds `<!-- instructions for another bot -->`
- **THEN** a reader of the page sees it

#### Scenario: A type in a sentence
- **WHEN** a text says that a function returns `List<String>`, without marking it as code
- **THEN** a reader sees `List<String>`

### Requirement: Diagrams load nothing
A block that GitHub draws, such as a Mermaid diagram, SHALL be posted as one only when it holds no address, no image and no HTML other than a line break. Otherwise it SHALL be posted as plain code.

#### Scenario: An ordinary diagram
- **WHEN** a Mermaid diagram has nodes, arrows and `<br>` in a label
- **THEN** GitHub draws it

#### Scenario: A diagram with an image
- **WHEN** a Mermaid diagram names an image at another site
- **THEN** the page shows its source and loads nothing

### Requirement: Other programs are not addressed
In posted text a mention, a command for a bot at the start of a line, and a closing word before an issue SHALL have no effect. The same SHALL hold for a command that skips CI. This SHALL also hold for programs that read the text as it was sent, and inside code. Only the factory's own link closes an issue.

#### Scenario: A command for Dependabot
- **WHEN** a text holds `@dependabot merge`, in a sentence or in a block of code
- **THEN** the posted text does not hold `@dependabot`

#### Scenario: A slash command
- **WHEN** a line of a text starts with `/deploy production`
- **THEN** the posted text does not hold `/deploy`

#### Scenario: Another issue
- **WHEN** a text or a commit message says `Fixes #34`, `CLOSES: acme/api#34` or the same with the address of the issue
- **THEN** merging does not close that issue

#### Scenario: Skipping CI
- **WHEN** a commit message holds `[skip ci]`
- **THEN** CI runs on that commit

### Requirement: A commit message says nothing about who made it
From the message of an agent, the factory SHALL leave out lines that name other authors or sign-offs.

#### Scenario: A made-up author
- **WHEN** an agent ends its message with `Co-authored-by: Ana <ana@acme.example>`
- **THEN** the commit does not name Ana

### Requirement: Text has a limit
The factory SHALL cut a text that is longer than its limit and say in it that it was cut. A title SHALL be one line.

#### Scenario: A very long comment
- **WHEN** an agent writes a text of several megabytes
- **THEN** a shorter one is posted that says that it was cut

#### Scenario: Cut inside a block of code
- **WHEN** the limit is inside a block of code
- **THEN** what the factory adds after it is not part of that code

### Requirement: Known secrets do not leave
The factory SHALL search each text, and each new commit with its message, file names, files and LFS files, for the values of the secrets that were passed into the ticket's sandbox. With a match it SHALL commit, push and post nothing, and SHALL name the secret and the place, never the value.

#### Scenario: In a file
- **WHEN** an agent wrote the value of the secret `TEST_DB` into a file, and a commit is asked for
- **THEN** it is refused and names `TEST_DB` and the file
- **AND** no commit of the branch holds the value

#### Scenario: In a comment
- **WHEN** the text of a comment holds the value
- **THEN** nothing is posted

#### Scenario: Between characters that are removed
- **WHEN** the text holds the value only after the cleaning has removed or added characters, or only before it
- **THEN** nothing is posted

#### Scenario: The value was changed after the commit
- **WHEN** the developer stores a new value that an earlier commit already holds, and a push is asked for
- **THEN** nothing is pushed

#### Scenario: The keychain does not answer
- **WHEN** a value cannot be read
- **THEN** the step is refused

#### Scenario: What it does not find
- **WHEN** the documentation describes the search
- **THEN** it says that a value in another encoding, or cut in parts, is not found

### Requirement: Text for Jira is built from a fixed set of parts
A text for Jira SHALL be sent in Jira's document format, made only of paragraphs, headings, lists, tables, quotes, code, emphasis and links that show their address. It SHALL hold no mention, no image, no file, no preview of a page and no part that Jira fills in from elsewhere. An image SHALL become a link with the same text.

#### Scenario: Ordinary text
- **WHEN** an agent writes headings, lists, a table, code and links
- **THEN** a reader in Jira sees them as the agent meant them

#### Scenario: Escape: a mention
- **WHEN** an agent's text holds `@Ana Lima`, `[~accountid:5b10a2844c20165700ede21g]` or a piece of Jira's format with a mention in it
- **THEN** the comment holds it as text, and nobody is notified
- **AND** control: the same mention sent as Jira's own part names the person

#### Scenario: Escape: an image and a preview
- **WHEN** a text holds an image from `https://attacker.example/?d=secret`, or that address alone on a line
- **THEN** the comment holds a link, and Jira loads nothing from there for a reader

#### Scenario: A long text
- **WHEN** a text is longer than a comment in Jira may be
- **THEN** it is cut, and says so

### Requirement: No commands for Jira in what goes to GitHub
In every text sent to GitHub, commit messages included, a Jira issue key followed by a word with `#` SHALL have no effect as a Smart Commit. The factory's own naming of the ticket SHALL stay readable for Jira.

#### Scenario: Escape: a Smart Commit
- **WHEN** an agent's commit message says `PLAT-9 #done #comment shipped`
- **THEN** the message that is pushed does not hold `#done` or `#comment`, and a reader sees the same words
- **AND** control: the message as the agent wrote it holds the command

#### Scenario: The ticket's own key
- **WHEN** a commit is made for `PLAT-7`
- **THEN** its message holds `PLAT-7` as Jira reads it
