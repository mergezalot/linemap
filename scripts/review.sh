#!/usr/bin/env bash
# Starts the studio on a branch, to try it out: here if it is the branch checked out here, else in
# its worktree, made beside the main checkout (../<repo>-<branch>) if there is none.
#   pnpm review [branch] [studio options...]   no branch: pick one with fzf
#   pnpm review --clean                        remove the sibling worktrees that are done with
# An existing worktree is brought up to date first (fast-forward), dependencies installed when
# missing or the lockfile changed, and a free port picked when 8000 is taken and no --port given.
# Plain bash with git, fzf (for picking) and gh (PR titles, optional).
set -euo pipefail
cd "$(dirname "$0")/.."

here=$(pwd -P)
die() { echo "review: $*" >&2; exit 1; }
say() { echo "review: $*" >&2; }

# the main checkout (first in the worktree list): siblings are named after it
main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
repo=$(basename "$main")
parent=$(dirname "$main")

# "path<TAB>branch" for each worktree with a branch checked out
worktrees() {
  git worktree list --porcelain | awk '
    /^worktree / { path = substr($0, 10) }
    /^branch refs\/heads\// { print path "\t" substr($0, 19) }'
}
worktree_of() { worktrees | awk -F'\t' -v b="$1" '$2 == b { print $1; exit }'; }

fetch() { git fetch --prune --quiet 2>/dev/null || say "git fetch failed; using what is here"; }

# ---------- --clean ----------
if [ "${1:-}" = --clean ]; then
  fetch
  gone=()
  while IFS=$'\t' read -r path branch; do
    [ "$path" = "$main" ] || [ "$path" = "$here" ] && continue
    case $path in "$parent/$repo"-*) ;; *) continue ;; esac
    [ -z "$(git -C "$path" status --porcelain 2>/dev/null)" ] || continue
    track=$(git for-each-ref --format='%(upstream:track)' "refs/heads/$branch")
    if git merge-base --is-ancestor "refs/heads/$branch" origin/master 2>/dev/null; then why='merged'
    elif [ "$track" = '[gone]' ]; then why='gone from origin'
    else continue; fi
    gone+=("$path")
    printf '  %-50s %s (%s)\n' "$path" "$branch" "$why"
  done < <(worktrees)
  [ ${#gone[@]} -gt 0 ] || { say "no worktrees to remove"; exit 0; }
  read -rp "Remove these ${#gone[@]} worktrees (their branches stay)? [y/N] " ok
  [ "$ok" = y ] || [ "$ok" = Y ] || exit 0
  for path in "${gone[@]}"; do git worktree remove "$path" && echo "removed $path"; done
  exit 0
fi

# ---------- which branch ----------
branch=
if [ $# -gt 0 ] && [ "${1#-}" = "$1" ]; then branch=$1; shift; fi
fetch

if [ -z "$branch" ]; then
  command -v fzf >/dev/null || die "fzf not found: install it, or name the branch (pnpm review <branch>)"
  # open PRs by branch, when gh is there and answers
  declare -A pr=()
  while IFS=$'\t' read -r head num title; do pr[$head]="#$num $title"; done < <(
    timeout 10 gh pr list --json number,title,headRefName --jq '.[] | [.headRefName, (.number | tostring), .title] | @tsv' 2>/dev/null || true)
  declare -A wt=()
  while IFS=$'\t' read -r path b; do wt[$b]=$path; done < <(worktrees)
  # local branches and remote-only ones, newest commit first; the branch is the row's first word
  rows=$(git for-each-ref --sort=-committerdate --format='%(refname)' refs/heads refs/remotes/origin |
    while read -r ref; do
      where=
      case $ref in
        refs/heads/*) b=${ref#refs/heads/}
           [ -n "${wt[$b]:-}" ] && where="[worktree]" ;;
        refs/remotes/origin/HEAD) continue ;;
        *) b=${ref#refs/remotes/origin/}; where='[remote]'
           git show-ref --verify --quiet "refs/heads/$b" && continue ;;
      esac
      [ "$b" = master ] && continue
      printf '%-36s %-10s %s\n' "$b" "$where" "${pr[$b]:-}"
    done)
  [ -n "$rows" ] || die "no branches besides master"
  # the preview: the branch's commits and files against master (its remote one if not here)
  preview='b={1}; git rev-parse -q --verify "refs/heads/$b" >/dev/null || b=origin/$b
    git log --oneline --color=always "master..$b"; echo; git diff --stat --color=always "master...$b"'
  pick=$(fzf --no-sort --reverse --prompt='review> ' --preview="$preview" <<<"$rows") || exit 0  # Esc: nothing picked
  branch=${pick%%[[:space:]]*}
  [ -n "$branch" ] || exit 0
fi

# ---------- where ----------
current=$(git symbolic-ref --short -q HEAD || true)
fresh=
if [ "$branch" = "$current" ]; then
  dir=$here
elif dir=$(worktree_of "$branch") && [ -n "$dir" ]; then
  :
else
  dir="$parent/$repo-${branch//\//-}"
  [ -e "$dir" ] && die "$dir exists but does not have $branch checked out"
  if git show-ref --verify --quiet "refs/heads/$branch"; then
    git worktree add --quiet "$dir" "$branch"
  elif git show-ref --verify --quiet "refs/remotes/origin/$branch"; then
    git worktree add --quiet --track -b "$branch" "$dir" "origin/$branch"
  else
    die "no branch $branch, here or on origin"
  fi
  fresh=1
fi
cd "$dir"

# ---------- up to date (a worktree that was there already) ----------
if [ "$dir" != "$here" ] && [ -z "$fresh" ]; then
  if [ -n "$(git status --porcelain)" ]; then
    say "$dir has uncommitted changes; starting it as it is"
  elif up=$(git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null); then
    read -r ahead behind < <(git rev-list --left-right --count "HEAD...@{u}")
    if [ "$behind" -gt 0 ] && [ "$ahead" -eq 0 ]; then
      git pull --ff-only --quiet && say "pulled $behind commit(s) from $up"
    elif [ "$behind" -gt 0 ]; then
      say "$branch and $up have diverged ($ahead here, $behind there): force-pushed?"
      read -rp "Reset $dir to $up, dropping the $ahead commit(s) only here? [y/N] " ok
      if [ "$ok" = y ] || [ "$ok" = Y ]; then git reset --hard --quiet "$up"; fi
    fi
  fi
fi

# ---------- dependencies ----------
if [ ! -f node_modules/.modules.yaml ] || [ pnpm-lock.yaml -nt node_modules/.modules.yaml ]; then
  pnpm install --frozen-lockfile
fi

# ---------- start ----------
# serve.mjs fails on a busy port, and several reviews may run at once
port=
for a in "$@"; do
  case $a in --port=*) port=${a#--port=} ;; --port) port=next ;; *) [ "$port" = next ] && port=$a ;; esac
done
if [ -z "$port" ]; then
  port=8000
  while (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; do port=$((port + 1)); done
  set -- "$@" --port "$port"
fi
echo "review: $branch in $dir, http://localhost:$port/studio.html"
unset INIT_CWD  # a [dir] given to the studio is relative to the worktree
exec pnpm studio "$@"
