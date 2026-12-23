# Design

## Context

- `readMachineConfig` in `src/config/machine.ts` is the one place where the factory reads the file for its own use. It parses with `Bun.YAML.parse` and gives the result to `checkConfig`. `shownConfig` in `src/control/settings.ts` calls it first and then parses the file again.
- `planChange` in `src/control/config-change.ts` parses the text itself, because it works on files that still have a mistake.
- `Bun.YAML.parse` (Bun 1.4.5) keeps the last of two equal keys and has no sign of the first, so `checkConfig` cannot see it. That is why its check for an owner or a site that is there twice finds only two spellings that differ in case.
- `keyThereTwice` in `src/config/edit.ts` looks for keys by the lines or commas of the text, at the top level only. `planChange` alone uses it.

See `proposal.md` for why, and the specs for what has to be refused.

## Goals / Non-Goals

**Goals:**
- One check, in the one place where text becomes configuration, so that no reader can leave it out.
- Bun's parser decides what a key is. The check never has its own opinion about the structure of the file.
- When the check does not understand something, the file is refused.

**Non-Goals:**
- A parser for YAML, or a check for YAML in general.
- To repair the file.

## Decisions

### 1. Give each key a name of its own, and parse once more

The check looks for what can be a key in the text, and puts a mark in its place: `k0z`, `k1z` and so on, with a beginning that is nowhere in the text. It remembers the name and the line of each. Then Bun parses the marked text. No two keys are equal now, so none is lost, and the maps in the result show which keys are beside each other. Two marks in one map with the same name are a double key.

- A mark in a comment or in a value does no harm: it never becomes a key in the result.
- A merge (`<<`) gets a mark too and is not carried out, so a key that overrides a merged value is there once.
- The name of a key is what Bun reads from it, so `interval`, `"interval"` and `'interval'` are the same.
- A quoted key gets a mark in quotes. Without them `{"a":1}` is no longer the same map.

**Tried on 23 December 2026** with a throwaway script and Bun 1.4.5. From 20,000 random contents, written in five forms (lines, braces, JSON in one line and in several, Windows line ends): none of the 100,000 valid files was refused, and all 100,000 with one planted double key were found. The 14 YAML examples in the docs pass. A file with 201 keys took 0.4 ms. The random contents held texts that look like keys, comments and anchors.

Rejected:
- **Make `keyThereTwice` look at every level.** It would be a parser for YAML of our own, and each form that it reads differently than Bun is a gap or a wrong refusal.
- **Rename one key at a time, and see whether its old name is still there.** This was the first idea. It refuses a valid key that overrides a merged value, and parses the file once for each key.
- **A YAML library.** A new dependency for one question, and the second parser may not agree with Bun on what the file says.

### 2. What is not understood is refused

After the parse each key in the result has to be a mark. One that is not was written in a form that the search does not know, such as `? people`, `*name :` or `{people}`. When the marked text cannot be parsed although the file can, the same holds. Both give the message of the spec "A key that cannot be checked is refused".

So a mistake in the search leads to a refusal that somebody sees, and not to a double key that nobody sees.

### 3. One function from text to content

A function in `src/config/machine.ts` takes the text and the path, parses, checks for double keys, and throws a `ConfigError` for both. `readMachineConfig`, `planChange` and `shownConfig` use it. `planChange` also uses it for the text that it made, before it is written.

`checkConfig` stays as it is: it takes content and not text. The check itself gets its own source, `src/config/double-keys.ts`, and `keyThereTwice` and `topKeys` go.

### 4. The message

`<path>: The key \`people\` is there twice, in lines 4 and 9. Only the last one counted until now. Keep one of them.` It names the lines, because the name alone does not say which project is meant. For two keys in one line it says "both in line 4". The name goes through `visibleName`, and values are never shown: one can be a private key that was pasted by mistake.

## Risks / Trade-offs

- **A file that works today is refused after an update** → The message has both lines and says which one counted, so the developer can keep the same behaviour by removing the other. A `wozka watch` that runs says so at the next start of a run.
- **A valid file is refused by mistake** → The random test of decision 1 becomes a test in the suite, with a fixed seed. The files in all styles of `test/config-change.test.ts` and the examples in the docs have to pass as well.
- **A later version of Bun parses differently** → The check uses that same parser, and the tests hold the forms. If Bun starts to refuse double keys itself, its error is shown as "no YAML that can be read", and the test for the message fails, so somebody notices.
- **The file is parsed twice at each read** → 0.4 ms for 201 keys.

## Decisions during implementation

**D1. An alias never keeps the name of another key (deviation).** Decision 1 gives each key a mark and leaves the rest of the text alone. In Bun an anchor before a key names the key itself. So in `&name people: [rui]` and then `*name : [mallory]`, the alias brings back the mark of the first key, both have the same mark, and the parser drops one of them again without a word. The check now also puts a text of its own in the place of each alias (`*name`) in the copy that it parses. As a value that text does no harm, because what the anchor holds is checked where it is written. As a key it leads to the message "written in a form in which the factory cannot tell", as the spec asks for `*name :`. Rejected: to refuse every anchor on a key, because that refuses valid files; and to look for `*name :` in the text, because `? *name` and an anchor on the line before get past it. Source: the spec "A key that cannot be checked is refused" and the goal that no double key passes. Rare: only a file with an anchor on a key and an alias as a key. Undo: "revert D1" takes out the replacement of aliases and three escape tests, and opens this gap again.

**D2. The name of a key has to be in the file's content (deviation).** Decision 2 says that a mistake in the search always leads to a refusal. That is not so when the search takes too much for one key: in `{ a: 1, 5 " , k: 1, k: 2, b": 3 }` the part between the two quotes looks like one key in quotes, and `k` twice is inside it. The check now also compares each name with the keys that the parser found in the file as it is. A name that is not there leads to the refusal "cannot tell". Keys inside a merge that is written out are left out of this, because another key can have taken their place. Rejected: never to accept a key in quotes that holds a colon, because such a key is valid under `tickets.fields`. Source: decision 2. Rare: only a file with quotes that belong to nothing. Undo: "revert D2" takes out the comparison and its test.

**D3. A changed file is checked for double keys before a way of writing it is chosen.** `editText`, the function that makes the new text for `wozka config set`, tries three ways: only the changed lines, the whole key, and the whole file. For `&often interval: 30` it does not find the key by its line, adds a second `interval` at the end, and takes that for right, because the last one counts. Decision 3 checks the text afterwards, so the developer would get a message about a double key that they never wrote. `editText` now takes a way only when each key is there once, and goes on to the next way otherwise. The check of decision 3 stays behind it. Rejected: only the check afterwards, because the change then fails although the third way works. Source: decision 3. Rare: a key at the top with an anchor or a tag before it. Undo: "revert D3" takes out one condition and one test; the change is then refused.

**D4. A private key or a token that is there twice is not shown, and the message says to remove both.** The new spec says that the message names the key. The spec of `apps` says that a private key or a token in the file is refused without showing it, with the command that stores a key. Both hold when such a secret, or a key for one such as `private_key`, is there twice. A name that is a secret itself is not shown: "A key that looks like a private key or a token is there twice". The message then says "Remove both" and names `wozka app-key`, or the command for the keychain for a `token` under `jira`. When only a value in the file looks like a secret, the usual message gets that advice at its end. Until the review of 23 December 2026 the message said "Keep one of them" here too, which would have left the secret in the file until the next try. Rejected: to name such a key, because the message goes to the terminal and through the MCP server to a session. Source: the existing requirement in `machine-configuration`. Rare: only after such a mistake, made twice. Undo: "revert D4" shows such a key and gives the usual advice.

**D5. A key without quotes that holds a comma, a bracket or a quote is accepted outside braces (changed after the review).** First the check refused every such key, such as `Points (a, b): 1` in a map under `tickets.fields`. The review of 23 December 2026 showed that this refuses a valid file, and that the message did not help. The check now takes the whole line up to the colon for the key when the file has a key of that name. Its mark keeps the commas, brackets and quotes. So when the choice is wrong, the parser parts the text at the same places as before, the mark is no key, and the file is refused; a double key cannot hide there. Inside braces such a key can still be refused, such as `{ 5": 1 }`, and the message and the docs say to use quotes. Rejected: to change only the message, because the spec allows a refusal only for a double key or for one that cannot be checked; and to follow the braces through the text, because that is a parser of our own. Source: the spec "The same key in different places is allowed". Rare: no key that the factory knows holds these characters. Undo: "revert D5" refuses these keys again.

**Tried again on 23 December 2026** with the finished check, and a throwaway script that changes files at random (quotes, brackets, anchors, aliases, line ends) and compares the answer with the library `yaml`. In 82,880 valid files none was refused wrongly, and each planted key was found. Runs over 155,000 more, before a last fix for a key in quotes after a byte order mark, gave the same. After the review, with the keys of D5 among the contents, 71,004 more valid files gave the same. Among the changed files the library saw a double key that the check did not in two cases. Both hold a lone carriage return, which Bun reads as the end of a line and the library does not; with an ordinary line end the library agrees. The test in the suite has 9,000 files and takes about a second. A file with 201 keys takes 0.2 ms in lines and 1 ms as one line of JSON.
