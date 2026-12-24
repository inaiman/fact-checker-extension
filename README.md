# Fact Checker

[עברית](README.he.md) · [Русский](README.ru.md) · [Engineering decisions](ENGINEERING.md) · [License](LICENSE.md)

**Highlight a claim on a web page and check it without leaving Chrome.**

Fact Checker is a lightweight Chrome extension that helps you check facts as you read. Right-click a highlighted sentence and choose **Check with Fact Checker**. You can review the wording before sending it for a check.

**Read in one language, get the explanation in another.** Highlight “Mars has two moons” in an English article and get a short explanation in Russian with links to the sources. You can choose English, Hebrew or Russian independently for the claim, the explanation and your preferred sources.

Version 0.2.0 · By [inaiman](https://github.com/inaiman)

| English | עברית | Русский |
| --- | --- | --- |
| ![English claim editor](screens/en.png) | ![Hebrew right-to-left editor](screens/he.png) | ![Russian claim editor](screens/ru.png) |

## How a check works

1. **Review the claim.** Edit the selected text, or type or paste a single claim. Nothing goes to a provider until you start the check.
2. **Choose your languages.** Set **Response language** for the explanation and **Source language** for the sources you prefer. Select **Check claim**. If the extension suggests a rewrite, review it before submitting again.
3. **Read the evidence.** The result is **Supported**, **Contradicted** or **Inconclusive**. Missing or conflicting evidence can lead to an inconclusive result. Unsupported input gets guidance instead of a verdict. Open the citations to judge the evidence yourself.
4. **Return later.** Open **History** to revisit a saved result or choose **Recheck** for fresh evidence.

<details>
<summary>See a result with a citation</summary>

![Checked statement, explanation, source and local saving status](screens/result.png)

Captured from the running extension with a controlled test response. This illustrates the interface without making a live provider request.
</details>

## Install locally

1. Extract the **fact-checker-0.2.0.zip** release into a permanent folder, or use this source snapshot. Open **START.html** locally for the offline guides.
2. In Chrome, open `chrome://extensions/`, enable **Developer mode** and choose **Load unpacked**.
3. Select only the **extension** folder containing `manifest.json`. Pin Fact Checker and open **Settings → Providers**.
4. Create an account with [Exa](https://dashboard.exa.ai/) or [Linkup](https://app.linkup.so/). Paste your own API key and choose **Save and activate**. One provider is sufficient. Saving a key does not test it.

[Setup screenshot](screens/setup.png) · [Full installation, troubleshooting and update guide](guide-en.html) · [Privacy notice](privacy-en.html)

To update, preserve the extension folder path and reload the existing entry. Copy unfinished drafts first. Removing the extension from Chrome can erase local settings, keys and History. Revoke the key with the provider if needed.

## Before checking sensitive or costly claims

- **Costs.** Assessment, evidence retrieval and retries can each consume credits. Even a saved match can require assessment. Check [Exa pricing](https://exa.ai/pricing) or [Linkup pricing](https://www.linkup.so/pricing) and your billing settings.
- **Recipients.** The provider receives your claim and checking instructions. An Exa quota or rate limit can send it to configured Linkup once per affected operation, even with automatic fallback off. See [Exa privacy](https://exa.ai/privacy-policy) and [Linkup privacy](https://www.linkup.so/privacy-policy).
- **Local data.** Chrome stores keys, preferences and saved results in your profile. Keep keys out of screenshots and claims. Saving is on by default. Private windows have separate drafts but share History and profiles. Clearing History cannot retract a submission.
- **Accuracy.** AI explanations can be wrong, sources may disappear and preferred languages are not guaranteed. Check original evidence before making consequential decisions.

## Engineering and release

| Engineering capability | Implementation |
| --- | --- |
| Browser extension development | Chrome Manifest V3 |
| API integration | Exa and Linkup |
| Internationalization | English, Hebrew and Russian |
| Bidirectional design | LTR and RTL |
| State management | Local history and session drafts |
| Reliability | Provider fallback and recovery |
| Quality assurance | 322 passing regression tests |
| Distribution | Verified release package |

The [engineering walkthrough](ENGINEERING.md) follows one claim through a Manifest V3 service worker, two provider adapters and local History. The tests blocked unmocked `fetch` calls. All **45 distribution files** matched the reviewed SHA-256 fingerprints.

## Feedback

How did Fact Checker work for you? [Report a bug, share feedback or suggest an improvement](https://github.com/inaiman/fact-checker-extension/issues/new/choose) in English, Hebrew or Russian.

I’d especially like to hear how easy it was to check highlighted text, whether the explanation made sense in your chosen language and how useful you found the sources.

**Issues are public.** Leave out API keys, personal details and sensitive claims. For security vulnerabilities, use **Security → Report a vulnerability** if available. Please keep vulnerability details out of public issues.

I welcome feedback, though I can’t promise a personal reply or future updates.

## Project status

Version 0.2.0 is the final planned release. Ongoing support and maintenance are outside the scope of this release.

## Usage

© 2026 inaiman. [Source-available license](LICENSE.md). You may review, install and evaluate the project, use it personally or for noncommercial education, and experiment privately. Preserve attribution and notices. Commercial exploitation, redistribution, republication and derivative products require prior written permission, subject to the license exceptions. The software is provided as is. You are responsible for API charges and decisions based on its output.
