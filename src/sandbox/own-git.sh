# Runs in a sandbox. Gives it a git repo of its own for the files in each worktree, with one commit of all of them. When
# there is one, adds a commit of the files as they are now. The first leaves out the folders of the others.
# Usage: own-git.sh <repo> <worktree> [<repo> <worktree within the first>]...
own() { git --git-dir="$repo" --work-tree="$files" -c core.hooksPath=/dev/null "$@"; }
save() {
  if [ ${#others[@]} -gt 0 ]; then
    # Before the first `add`, or git would take their folders for repos inside this one. An agent can have added one.
    mkdir -p "$repo/info" && printf '/%s/\n' "${others[@]}" | sed 's/[][*?\\]/\\&/g' > "$repo/info/exclude" || return 1
    own --literal-pathspecs rm -r --force --cached --quiet --ignore-unmatch -- "${others[@]}" >/dev/null 2>&1
  fi
  # A repo inside this one can make git complain. The other files count.
  own add --all --ignore-errors >/dev/null 2>&1
  own commit --quiet --no-verify --allow-empty --message "The files as the factory has them" >/dev/null
}
others=()
for ((i = 4; i <= $#; i += 2)); do other=${!i}; others+=("${other#"$2"/}"); done
while [ $# -gt 0 ]; do
  repo=$1 files=$2
  shift 2
  if ! { [ -d "$repo" ] && save; }; then
    rm -rf "$repo"
    mkdir -p "$(dirname "$repo")" && GIT_DIR=$repo GIT_WORK_TREE=$files git init --quiet --template= --initial-branch=main || exit 1
    own config user.name agent && own config user.email agent@example.invalid && save || exit 1
  fi
  others=()
done
