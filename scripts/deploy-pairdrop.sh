#!/usr/bin/env bash
set -euo pipefail

export PATH=/opt/pairdrop-node/v22.23.5/bin:/usr/bin:/bin
request=${SSH_ORIGINAL_COMMAND:-${1:-}}
target=${request#check }
if [[ ! "$target" =~ ^[0-9a-f]{40}$ ]]; then
    echo 'Expected the full SHA of a tested commit.' >&2
    exit 1
fi

cd /opt/pairdrop
git_dir=$(git rev-parse --absolute-git-dir)
exec 9>"$git_dir/pairdrop-deploy.lock"
flock -n 9 || { echo 'A PairDrop deployment is running.' >&2; exit 1; }

if [[ -n "$(git status --porcelain)" ]]; then
    echo 'Resolve local changes in /opt/pairdrop before deploying.' >&2
    exit 1
fi

if [[ "$(git branch --show-current)" != master ]] ||
    [[ "$(git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null)" != origin/master ]]; then
    echo 'Expected /opt/pairdrop to be on master and tracking origin/master.' >&2
    exit 1
fi

git fetch --no-tags origin refs/heads/master:refs/remotes/origin/master
if [[ "$(git rev-parse origin/master)" != "$target" ]]; then
    echo 'origin/master moved. Run checks and deploy its new head.' >&2
    exit 1
fi

previous=$(git rev-parse HEAD)
if ! git merge-base --is-ancestor "$previous" "$target"; then
    echo 'The checked-out commit cannot fast-forward to the release branch.' >&2
    exit 1
fi

check_health() {
    curl --fail --silent --show-error --retry 5 --retry-connrefused \
        --retry-delay 1 --max-time 3 --output /dev/null http://127.0.0.1:3000/config
}

if [[ "$request" == "check $target" ]]; then
    sudo -n -l /usr/bin/systemctl restart pairdrop.service > /dev/null
    check_health
    echo "Deployment preflight passed for $target. Current checkout: $previous."
    exit 0
fi

staging=''
can_remove_staging=true
cleanup() {
    if [[ -n "$staging" && "$can_remove_staging" == true ]]; then
        rm -rf -- "$staging"
    fi
}
trap cleanup EXIT

if [[ ! -d node_modules ]] || ! git diff --quiet "$previous" "$target" -- package.json package-lock.json .npmrc; then
    staging=$(mktemp -d "$git_dir/pairdrop-release.XXXXXX")
    git show "$target:package.json" > "$staging/package.json"
    git show "$target:package-lock.json" > "$staging/package-lock.json"
    if git cat-file -e "$target:.npmrc" 2>/dev/null; then
        git show "$target:.npmrc" > "$staging/.npmrc"
    fi
    npm --prefix "$staging" ci --omit=dev --ignore-scripts
fi

apply_release() {
    if [[ -n "$staging" ]]; then
        if [[ -e node_modules || -L node_modules ]]; then
            mv -T -- node_modules "$staging/previous-dependencies" || return
        fi
        mv -T -- "$staging/node_modules" node_modules || return
    fi
    sudo -n /usr/bin/systemctl restart pairdrop.service && check_health
}

restore_previous() {
    if [[ "$(git branch --show-current)" != master || "$(git rev-parse HEAD)" != "$target" ]]; then
        echo 'The checkout changed during deployment. Inspect it before restoring the previous commit.' >&2
        return 1
    fi
    git reset --keep "$previous" || return
    if [[ -n "$staging" ]]; then
        if [[ ! -e "$staging/node_modules" && -e node_modules ]]; then
            mv -T -- node_modules "$staging/failed-dependencies" || return
        fi
        if [[ -e "$staging/previous-dependencies" || -L "$staging/previous-dependencies" ]]; then
            mv -T -- "$staging/previous-dependencies" node_modules || return
        fi
    fi
    sudo -n /usr/bin/systemctl restart pairdrop.service && check_health
}

echo "Deploying $target from $previous. Restarting PairDrop will clear temporary rooms."
git merge --ff-only "$target"
can_remove_staging=false
if apply_release; then
    can_remove_staging=true
    echo "PairDrop is healthy at $target."
elif restore_previous; then
    can_remove_staging=true
    echo "Deployment failed. PairDrop is healthy again at $previous." >&2
    exit 1
else
    echo "Deployment and rollback failed. Previous commit: $previous" >&2
    if [[ -n "$staging" ]]; then
        echo "Dependency staging was kept at $staging." >&2
    fi
    exit 1
fi
