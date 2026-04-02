# OpenAI Provider List Compact Sort Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the `OpenAI 兼容提供商` secondary list render in a more compact summary layout and display items in the order `enabled -> disabled`, then `priority` high to low, without changing the first-level provider sections or breaking edit/delete/toggle actions.

**Architecture:** Keep the source `openaiProviders` state in `AiProvidersPage` unchanged and add a focused OpenAI-only display helper that derives a sorted view model with `originalIndex`. Update `OpenAISection` to render the sorted view model and route all actions through `originalIndex`, while scoping compact spacing styles to the OpenAI section only.

**Tech Stack:** React 19, TypeScript, Vite, SCSS modules, Node.js `node:test`.

---

## File Map

- Create: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/src/components/providers/OpenAISection/openaiProviderDisplayList.ts`
  - Pure helper for deriving the sorted OpenAI provider display list and preserving `originalIndex`.
- Modify: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/src/components/providers/OpenAISection/OpenAISection.tsx`
  - Consume the display helper, render the compact summary rows, and keep edit/delete/toggle callbacks mapped to `originalIndex`.
- Modify: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/src/pages/AiProvidersPage.module.scss`
  - Add OpenAI-specific compact layout styles without changing shared `.item-row` behavior used by other sections.
- Create: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisplayList.test.ts`
  - TDD coverage for sort order and original-index mapping.
- Reference: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisabled.test.ts`
  - Existing OpenAI disabled-provider regression coverage that must remain green.
- Reference: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/docs/superpowers/specs/2026-04-02-openai-provider-list-compact-sort-design.md`
  - Approved design and scope guard.

---

### Task 1: Write the failing tests for OpenAI display sorting

**Files:**
- Create: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisplayList.test.ts`
- Create: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/src/components/providers/OpenAISection/openaiProviderDisplayList.ts`

- [ ] **Step 1: Write the first failing sort-order test**

Add a test like:
```ts
test('sorts enabled providers before disabled providers, then by priority descending', () => {
  const result = buildOpenAIProviderDisplayList([
    { name: 'disabled-high', disabled: true, priority: 100, baseUrl: 'https://d1', apiKeyEntries: [] },
    { name: 'enabled-low', disabled: false, priority: 10, baseUrl: 'https://e1', apiKeyEntries: [] },
    { name: 'enabled-high', disabled: false, priority: 90, baseUrl: 'https://e2', apiKeyEntries: [] }
  ]);

  assert.deepEqual(result.map((entry) => entry.item.name), [
    'enabled-high',
    'enabled-low',
    'disabled-high'
  ]);
});
```

- [ ] **Step 2: Run the new test file to verify the red state**

Run: `node --test /Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisplayList.test.ts`
Expected: FAIL because `openaiProviderDisplayList.ts` or its exports do not exist yet.

- [ ] **Step 3: Extend the same test file with the missing-priority rule**

Add a second failing test like:
```ts
test('treats missing priority as lower than numeric priority within the same enabled state', () => {
  const result = buildOpenAIProviderDisplayList([
    { name: 'enabled-none', baseUrl: 'https://e0', apiKeyEntries: [] },
    { name: 'enabled-5', priority: 5, baseUrl: 'https://e5', apiKeyEntries: [] },
    { name: 'enabled-1', priority: 1, baseUrl: 'https://e1', apiKeyEntries: [] }
  ]);

  assert.deepEqual(result.map((entry) => entry.item.name), [
    'enabled-5',
    'enabled-1',
    'enabled-none'
  ]);
});
```

- [ ] **Step 4: Re-run the test file and confirm it still fails for missing behavior, not syntax**

Run: `node --test /Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisplayList.test.ts`
Expected: FAIL with missing export or assertion failures.

---

### Task 2: Add the failing mapping test, then implement the minimal helper

**Files:**
- Modify: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisplayList.test.ts`
- Modify: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/src/components/providers/OpenAISection/openaiProviderDisplayList.ts`

- [ ] **Step 1: Add the failing original-index mapping test**

Add a test like:
```ts
test('preserves original indexes after sorting so UI actions target the correct source item', () => {
  const result = buildOpenAIProviderDisplayList([
    { name: 'third', disabled: true, priority: 50, baseUrl: 'https://3', apiKeyEntries: [] },
    { name: 'first', disabled: false, priority: 20, baseUrl: 'https://1', apiKeyEntries: [] },
    { name: 'second', disabled: false, priority: 10, baseUrl: 'https://2', apiKeyEntries: [] }
  ]);

  assert.deepEqual(
    result.map(({ item, originalIndex }) => ({ name: item.name, originalIndex })),
    [
      { name: 'first', originalIndex: 1 },
      { name: 'second', originalIndex: 2 },
      { name: 'third', originalIndex: 0 }
    ]
  );
});
```

- [ ] **Step 2: Run the targeted test file and keep it red**

Run: `node --test /Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisplayList.test.ts`
Expected: FAIL because the helper still does not implement the required view-model behavior.

- [ ] **Step 3: Implement the smallest helper that satisfies the tests**

Create a focused helper surface:
```ts
export interface OpenAIProviderDisplayEntry {
  item: OpenAIProviderConfig;
  originalIndex: number;
}

export function buildOpenAIProviderDisplayList(
  providers: OpenAIProviderConfig[]
): OpenAIProviderDisplayEntry[] {
  // enabled first, numeric priority desc, missing priority last, stable on original index
}
```

- [ ] **Step 4: Re-run the targeted helper tests until they pass**

Run: `node --test /Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisplayList.test.ts`
Expected: PASS.

- [ ] **Step 5: Do the smallest green-state refactor only if needed**

Allowed refactors:
- extract `getOpenAIProviderPrioritySortValue`
- extract `compareOpenAIProviderDisplayEntries`
- keep all logic in the helper and out of JSX

---

### Task 3: Wire the helper into `OpenAISection` and add the compact summary layout

**Files:**
- Modify: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/src/components/providers/OpenAISection/OpenAISection.tsx`
- Modify: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/src/pages/AiProvidersPage.module.scss`

- [ ] **Step 1: Replace raw `configs` rendering with the sorted display list**

Inside `OpenAISection`, derive:
```ts
const displayConfigs = useMemo(() => buildOpenAIProviderDisplayList(configs), [configs]);
```
Then pass `displayConfigs` into `ProviderList` and keep every callback routed through `originalIndex`.

- [ ] **Step 2: Keep actions bound to source indexes**

Update callback wiring so the rendered row can sort freely while actions remain source-safe:
```ts
onEdit(displayEntry.originalIndex)
onDelete(displayEntry.originalIndex)
onToggle(displayEntry.originalIndex, value)
```
Do not rewrite the source `configs` array order in `AiProvidersPage`.

- [ ] **Step 3: Compress the summary information at the top of each OpenAI row**

Implement the compact summary structure:
```tsx
<div className={styles.openaiSummaryHeader}>
  <div className={styles.openaiSummaryTitleGroup}>...</div>
  <div className={styles.openaiSummaryMeta}>...</div>
</div>
<div className={styles.openaiBaseUrlRow}>...</div>
<div className={styles.openaiSummaryBadges}>...</div>
```
Top summary must include:
- provider name
- enabled/disabled badge
- priority badge or value when present
- base URL
- optional summary badges for key count, model count, and prefix

- [ ] **Step 4: Scope the compact styles to OpenAI only**

Add OpenAI-specific classes in `AiProvidersPage.module.scss` and avoid changing:
```scss
.item-row
.item-meta
.item-actions
```
Expected styling direction:
- tighter top/bottom spacing
- smaller gaps between summary rows
- denser badge layout
- no visual change to Gemini/Codex/Claude/Vertex rows

- [ ] **Step 5: Re-run the targeted helper test after UI wiring**

Run: `node --test /Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisplayList.test.ts`
Expected: PASS and no regressions introduced by the UI integration.

---

### Task 4: Run regression tests, verify build, then do minimal cleanup

**Files:**
- Modify if needed: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/src/components/providers/OpenAISection/openaiProviderDisplayList.ts`
- Modify if needed: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/src/components/providers/OpenAISection/OpenAISection.tsx`
- Modify if needed: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/src/pages/AiProvidersPage.module.scss`
- Modify if needed: `/Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisplayList.test.ts`

- [ ] **Step 1: Run the OpenAI-specific regression tests**

Run: `node --test /Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisplayList.test.ts /Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisabled.test.ts`
Expected: PASS.

- [ ] **Step 2: Run the broader front-end test suite**

Run: `node --test /Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/*.test.ts /Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/*.test.mjs`
Expected: PASS, or a clearly identified pre-existing unrelated failure that is left untouched.

- [ ] **Step 3: Run the production build to catch type and bundle regressions**

Run: `npm -C /Volumes/Data/vscode/CPAM-WITH-BACK/frontend run build`
Expected: PASS.

- [ ] **Step 4: Perform only the smallest post-green cleanup**

Allowed cleanup:
- rename helper types/functions for clarity
- remove duplicated badge/value formatting
- tighten SCSS names if any are misleading

Do not expand scope to other provider sections.

- [ ] **Step 5: Re-run the same verification commands after cleanup**

Run: `node --test /Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisplayList.test.ts /Volumes/Data/vscode/CPAM-WITH-BACK/frontend/tests/openaiProviderDisabled.test.ts`
Expected: PASS.

Run: `npm -C /Volumes/Data/vscode/CPAM-WITH-BACK/frontend run build`
Expected: PASS.

- [ ] **Step 6: Commit the implementation once verification is green**

Run:
```bash
git -C /Volumes/Data/vscode/CPAM-WITH-BACK add \
  frontend/src/components/providers/OpenAISection/openaiProviderDisplayList.ts \
  frontend/src/components/providers/OpenAISection/OpenAISection.tsx \
  frontend/src/pages/AiProvidersPage.module.scss \
  frontend/tests/openaiProviderDisplayList.test.ts

git -C /Volumes/Data/vscode/CPAM-WITH-BACK commit -m "feat: compact and sort openai provider list"
```
Expected: A single implementation commit containing the TDD-backed OpenAI list change.
