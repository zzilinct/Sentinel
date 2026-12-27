# This website has moved

Sentinel's website is <https://zzilinct.github.io/Sentinel/>. Its source, and everything else, is in
[zzilinct/Sentinel](https://github.com/zzilinct/Sentinel).

The pages here only send visitors on: each one, and the 404 page, opens the same page at the new address with its
query and its `#` part. Without JavaScript the page moves on by itself, without them, and shows a plain link. The
website this repository used to hold is in its history, and in the branch `archive/website` of the main repository.
Do not delete this repository: old links would stop working.

## How these files get here

They are kept in `deploy/old-site/` of the main repository. To push them, replace everything in this repository except
`.github/` with that folder's contents. Its own workflow (`.github/workflows/static.yml`) serves whatever is pushed to
`main`, so it needs no change:

```bash
git clone https://github.com/wyattbombara/sentinel old-site
git -C old-site rm -rq --ignore-unmatch -- . ':!.github'
cp -r Sentinel/deploy/old-site/. old-site/
git -C old-site add -A
git -C old-site commit -m "The website moved to zzilinct.github.io/Sentinel"
git -C old-site push origin main
```

To go back, `git -C old-site revert --no-edit HEAD` and push.
