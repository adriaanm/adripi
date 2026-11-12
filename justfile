# adripi maintenance

# shell syntax, config templates, and offline deployment/layout fixtures
check:
    bash -n install.sh
    node scripts/check-configs.mjs
    node --test scripts/deploy-fork.test.mjs scripts/set-npm-command.test.mjs scripts/runtime-patch.test.mjs

# apply the verified pinned runtime policy to local fork dependencies after provisioning
prepare-runtime:
    node scripts/runtime-patch.mjs forks/pi-sbx/runtime-patch.json forks/pi-sbx/node_modules/@anthropic-ai/sandbox-runtime

# build the compiled third fork; required before a built-mode deploy
build-subagents:
    node scripts/build-subagents.mjs
    node --test forks/pi-subagents/test/build/child-authority.test.mjs

# registered child SDK/IPC + native deferred API seam; explicit doubles, no deploy/OS proof
check-child-composition: build-subagents
    node --test scripts/child-composition.test.mjs scripts/deferred-runtime.test.mjs

# install packages, deploy the vendored forks, and seed configs
install:
    ./install.sh

# stage and commit the current setup
commit: check
    git add -A
    git commit -m "update Pi setup"
