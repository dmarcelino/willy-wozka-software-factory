# Spec Delta

## ADDED Requirements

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

## MODIFIED Requirements

### Requirement: All posted text is cleaned
Every text that the factory posts to GitHub or Jira SHALL go through the rules of this specification: titles, descriptions, comments and commit messages. There SHALL be no way to post text past them.

#### Scenario: A new kind of text
- **WHEN** a later part of the factory posts a text that did not go through them
- **THEN** the factory does not compile, or a test fails

#### Scenario: Ordinary text
- **WHEN** an agent writes headings, lists, tables, code, links and a diagram without addresses
- **THEN** GitHub shows them as the agent meant them
