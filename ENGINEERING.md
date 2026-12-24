# From a selection to a cited result

[Fact Checker](README.md) · Version 0.2.0 · [Source](extension/)

Consider a reader who highlights a sentence in Hebrew, wants primary sources in English and prefers an explanation in Russian. A single language setting would make that workflow impossible. The extension treats the interface, claim, source preference and explanation as separate choices. Stronger evidence can take priority over the preferred source language.

## Where decisions happen

| Stage | Design choice | Implementation |
| --- | --- | --- |
| Capture | The context menu imports selected text without submitting it. A conflicting draft requires a choice. | [Selection](extension/background/selection.js) · [Popup](extension/popup/popup.js) |
| Assessment | One factual assertion proceeds. Ambiguous wording may prompt clarification. A suggested rewrite requires a second deliberate submission. | [Assessment](extension/providers/claim-assessment.js) |
| Evidence | The worker coordinates provider access. Each adapter maps its response into a common result. Unusable responses follow an error path. | [Worker](extension/background/service-worker.js) · [Exa](extension/providers/initial-provider.js) · [Linkup](extension/providers/linkup-provider.js) |
| Presentation | The interface distinguishes evidence, unsupported input and service failures. Readers can open citations themselves. | [Result handling](extension/background/check-result.js) · [Localization](extension/localization.js) |
| Revisit | A saved match can avoid another evidence lookup. Rechecking explicitly requests fresh evidence. | [History](extension/background/check-history.js) · [History view](extension/history/history.js) |

## Trade-offs

**Browser access.** The [manifest](extension/manifest.json) requests storage and context menus, with host access limited to the Exa and Linkup API domains. No general page-reading permission is required. This limits selection support in editable fields and some document viewers.

**Recovery and privacy.** [Profiles](extension/background/profile-store.js) persist locally so the user can switch providers. Session drafts are separated by browsing context. History is shared between ordinary and permitted private windows. Disabling saving does not prevent processing or erase existing records.

**Availability and cost.** A retry can make another provider a recipient of the claim. Even with automatic fallback disabled, Exa quota or rate limits can trigger a configured Linkup request once per affected operation. [Privacy details](privacy-en.html)

## Verification evidence

The frozen release passed 322 of 322 Node.js tests under Node 24.24.0 with unmocked fetch blocked. No failures, skips or cancellations were recorded. Coverage included provider errors, fallback, localization, draft recovery, History, manifest and distribution checks. The development test suite is separate from the distributed extension.

The distribution contains 38 runtime files and seven offline pages. All 45 extracted files matched their reviewed SHA-256 fingerprints. Earlier Windows checks used Chrome for Testing 159.0.8154.112, disposable profiles, controlled provider responses and a same-path upgrade exercise. These checks measure application behavior. They do not establish live service availability, factual accuracy or universal accessibility.
