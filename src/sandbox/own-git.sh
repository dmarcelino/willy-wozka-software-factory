# Runs in a sandbox. Gives it a git repo of its own for the files in the worktree, with one commit of all of them.
# When there is one, adds a commit of the files as they are now. Usage: own-git.sh <worktree>
repo=$HOME/.wozka/git
own() { git --git-dir="$repo" --work-tree="$1" -c core.hooksPath=/dev/null "${@:2}"; }
save() {
  # A repo inside this one can make git complain. The other files count.
  own "$1" add --all --ignore-errors >/dev/null 2>&1
  own "$1" commit --quiet --no-verify --allow-empty --message "The files as the factory has them" >/dev/null
}
if [ -d "$repo" ] && save "$1"; then exit 0; fi
rm -rf "$repo"
mkdir -p "$(dirname "$repo")" && GIT_DIR=$repo GIT_WORK_TREE=$1 git init --quiet --template= --initial-branch=main || exit 1
own "$1" config user.name agent && own "$1" config user.email agent@example.invalid && save "$1"
