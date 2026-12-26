# Your own GitHub App for the comments

Without an app, everything the factory writes on GitHub appears under your account, because the token is yours ([github.md](github.md)). With a GitHub App of your own, its comments, replies, verdicts and notices appear under the app's name. Then you see at once which comment is the factory's, and GitHub can notify you of it.

An app is optional, and you choose it per owner of repos: a user or an organization. Where no app is configured, nothing changes.

**Experimental:** not tried yet with a real GitHub App.

**Not tried with the real GitHub yet.** What this page says of GitHub comes from its documentation, read on 23 December 2026. The factory was tried with a stand-in for GitHub (`test/github-app.test.ts`, `test/host-steps-app.test.ts`). [testing.md](testing.md#the-tests-with-github) says how to try it with an app of yours.

## What the app does, and what stays yours

| Under the app's account | Under your account, with your token |
|---|---|
| Comments, also the notices of a pause, a refusal or a failed run | Reading, and every push |
| Replies in the threads of review comments | Code pull requests |
| The verdict on a pull request handed to the factory | Closing pull requests and issues, and deleting branches |
| With `spec_pull_requests: true`: opening the spec pull request of a story | Moving the status of an issue on a Project |

You still need [the token](github.md#the-token) for each repo. Code pull requests are always yours, so GitHub never takes your own approval of one ([below](#spec-pull-requests)).

**The app decides nothing.** A label, an assignment, a comment, a review or a reply by its account starts nothing, answers no question and approves nothing, also when the factory lost its records (`test/poller.test.ts`, "the app's account decides nothing").

**A ticket still ends while the app cannot be used.** When its issue is closed and the app is suspended, not installed, or has no key or other rights, the factory leaves out the comment that goes with the close, says so in `wozka watch`, and closes the pull request with your token (`test/host-steps-app.test.ts`, "the end of a ticket while the app cannot be used").

**There is no way back to your account by itself.** When the app cannot post, the step fails and says why, and nothing is posted under your name in its place. To post under your account again, take the app out of `config.yaml`.

## Make the app

1. On GitHub, open the settings of the account that owns the repos: your own Settings, or those of the organization. There: Developer settings, GitHub Apps, New GitHub App. In an organization only an owner, or somebody an owner made a manager of its apps, can do this.
2. Give it a name, such as `acme-wozka`. Its comments appear under that name. GitHub also asks for a homepage: any address of yours does.
3. Under Webhook, take away the mark at "Active". The factory asks GitHub itself, and needs no webhook.
4. Under "Repository permissions", give these and nothing more. GitHub adds reading "Metadata" by itself:

   | Right | Access |
   |---|---|
   | **Issues** | Read and write |
   | **Pull requests** | Read and write |

5. Choose "Only on this account". A private app can be installed only on the account that owns it, so repos of two owners need two apps.
6. Make the app. Its page shows the **App ID**, a number.
7. On the same page, under "Private keys", generate one. GitHub gives it as a file that ends in `.pem`, once.
8. Under "Install App", install it on the account, with "Only select repositories" and only the repos the factory works on. In an organization, an owner may have to do or approve this.

**The factory refuses an app with other rights**, because whoever has its key has all of them. It takes "Contents: read" and "Metadata: read" besides the two above. It names each right that is missing or too much. After you change the rights of an app, the change has to be accepted where the app is installed.

## Store the key

```bash
wozka app-key 123456 ~/Downloads/acme-wozka.private-key.pem
```

The command reads the file, asks GitHub with the key about the app, and stores the key only when GitHub takes it for the app with this id: in the keychain on macOS, and in the keyring or a private file on Linux ([credentials.md](credentials.md)). It then says the name and the owner of the app, and what is left to do. It takes the place of another key for the same app. It does not change the file: remove it yourself afterwards. The key is in no argument of a program, and is never shown.

Make a key for each machine. When one is lost or stolen, delete that key on the page of the app, and the others go on.

To remove the key here, on macOS, from the keyring of Linux, or its private file:

```bash
security delete-generic-password -s wozka-github-app -a 123456
secret-tool clear service wozka-github-app account 123456
rm ~/.wozka/credentials/wozka-github-app/123456
```

## Name it in config.yaml

```yaml
projects:
  - repo: github.com/acme/webshop
apps:
  acme:                        # the owner of the repos: a user or an organization
    id: 123456                 # the App ID
    spec_pull_requests: false  # true: the app also opens the spec pull requests of stories
```

You can also use `wozka config set apps.acme '{ id: 123456 }'`. The factory reads this again for each step that posts and before each run. `wozka watch` looks the app up at its start, says which app posts where, and says when one cannot. An app that you add while it runs, or that it could not look up, is looked up before the next pass. The keys are in [configuration.md](configuration.md).

When the app cannot be used in a repo of a ticket, no run starts on the ticket, and the message says what to do (`test/engine.test.ts`, "the app of the owner").

## Spec pull requests

GitHub does not let anybody approve a pull request that they opened. A story's spec pull request is opened under your account, so you approve it with a label or a comment ([stories.md](stories.md#how-to-approve)).

With `spec_pull_requests: true` the app opens it. Then you can also approve it in a review, on GitHub's own page, and that starts the build. The build does not read the text of such a review: to ask for a change, comment or request changes.

**Where a repo requires a review before a merge**, know what this means. An approval of yours on a pull request the app opened counts for GitHub as that of somebody else than the author, although you and the factory are the only ones who saw it. The factory uses the app for spec pull requests only. It closes them when the code pull request opens, and does not merge them. Nothing on GitHub stops a person from merging one. Code pull requests stay yours, so there GitHub still asks for somebody else (`test/host-steps-app.test.ts`, "a code pull request").

## Who has the key

**Whoever has the private key can write as the app in every repo it is installed on**, until you delete the key on GitHub: comments, reviews, labels, and closing issues and pull requests. They cannot change code with it, and can read it only if you gave "Contents: read". So:

- Install the app on the chosen repos only.
- Keep the key nowhere but where `wozka app-key` stored it. A program that runs as you, outside a sandbox, can read it there. The factory cannot prevent that.

**Where the key and the tokens go.** The factory reads the key when a step needs it, and signs a short proof with it, for less than 10 minutes. For that GitHub gives a token that lasts an hour. The factory asks for one that works only in the one repo and only for issues and pull requests, keeps it in memory, and forgets it after the step. Neither is in an argument, the state, a message, Archon's environment or a sandbox. No file has them, but for the key in its private file on Linux. Both go to `api.github.com` only, and a redirect is not followed with them (`test/github-app.test.ts`).

## When something is wrong

| The message says | Do |
|---|---|
| There is no key of the app | Store it with `wozka app-key` |
| GitHub does not take the key | It is the key of another app, or was deleted: make another and store it. Or the clock of this computer is wrong: GitHub refuses a proof from another time |
| The app is not installed on the repo | On the page of the app, under "Install App", add the repo |
| The app is suspended | An owner of the account ends that in its settings, under "GitHub Apps" |
| It needs a right, or may do more than it needs | Change the rights under "Permissions & events", and accept the change where the app is installed |

## Stop using it

1. Take the entry out of `config.yaml`: the next comment is under your account.
2. Remove the key from your machine, as above.
3. On GitHub, delete the key, or uninstall or delete the app. Its comments stay.

The factory still knows by their ids the comments and replies that the app posted. From its next start on, `wozka watch` treats the app's account as that of any other bot: it starts nothing and approves nothing, but a review by it counts like one of a colleague while GitHub says that it has write access. So uninstall the app, or delete its keys, when you no longer use it.

## What was not tried

- **(unverified)** Every call of the app's with the real GitHub: signing in, the token, a comment, a reply, a draft pull request without a right for the content, and what GitHub answers for a suspended app or a missing right.
- **(unverified)** That GitHub counts your approval on a pull request of the app's where a repo requires one.
- **(unverified)** That GitHub notifies you of the app's comments as of those of another person.
