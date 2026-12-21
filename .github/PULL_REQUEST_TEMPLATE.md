## Summary

<!-- Describe what changed and why in 1-3 sentences. -->

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Documentation or assets
- [ ] Refactor or test improvement

## Checklist

- [ ] Node.js >= 18, CommonJS, standard library only (**zero new npm dependencies**)
- [ ] New or changed behavior has tests in temporary directories (never touches `~/.claude`)
- [ ] Hooks fail open (exit `0` with no stdout on internal errors)
- [ ] No personal paths, names, email addresses, or session IDs added
- [ ] LF line endings preserved
- [ ] `node --test` passes
- [ ] `node scripts/hygiene.js` passes
