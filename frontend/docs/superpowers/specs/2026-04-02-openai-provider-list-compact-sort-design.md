# OpenAI Provider List Compact Sort Design

**Date:** 2026-04-02

## Goal

Improve the `OpenAI 兼容提供商` secondary list on the AI Providers page so it is more compact and automatically sorted, without changing the first-level provider sections or the edit-page data model.

## Background

The current `OpenAI 兼容提供商` list uses the same roomy row layout as other provider sections. That makes each provider entry taller than necessary and wastes vertical space when multiple providers are configured.

The user wants three changes, but only inside the `OpenAI 兼容提供商` secondary list:

- keep the existing first-level provider grouping unchanged
- make each provider row more compact
- automatically sort enabled providers above disabled providers
- within the same enabled/disabled state, sort by `priority` from high to low

This must not expand scope to Gemini, Codex, Claude, Vertex, or other sections.

## Scope

In scope:

- only the list rendering inside the `OpenAI 兼容提供商` section
- front-end sorting for display order
- compact summary-style layout for each OpenAI provider row
- tests for sorting and action/index safety

Out of scope:

- changing any first-level provider section order
- changing Gemini / Codex / Claude / Vertex row layouts
- changing the OpenAI provider edit page fields
- changing backend config format or API payload shape
- introducing a collapsible row interaction

## Requirements

### Sorting

The rendered list must follow this rule:

1. enabled providers first
2. disabled providers after enabled providers
3. within the same state, higher `priority` first
4. entries with no `priority` must sort after entries that have a numeric `priority`

The sorting is a presentation rule for the AI Providers page. It must not require rewriting the stored provider array order.

### Action Safety

The current OpenAI section uses list indexes for:

- edit navigation
- delete actions
- enable / disable toggle actions

After adding display sorting, those actions must still target the original provider entry rather than the sorted display index.

### Layout

The OpenAI provider row should stay recognizable as the current card-like row, but be compressed into a summary layout:

- top row: provider name, enabled/disabled state, and `priority`
- second row: `baseUrl`
- summary badges row: show compact metadata such as key count, model count, and prefix only when present
- existing detailed areas such as headers, model tags, test model, success/failure stats, and status bar remain available below

The design should reduce row height mainly by tightening spacing, reducing vertical gaps, and making the top information hierarchy denser.

### Isolation

The compact layout changes must be scoped so they do not unintentionally affect other provider sections that also use the shared list primitives.

## Recommended Approach

Implement the feature as a view-layer transformation inside the OpenAI provider section.

### Display Model

Before rendering, derive a display list shaped like:

- `item`: the original `OpenAIProviderConfig`
- `originalIndex`: the index in the unsorted source array

Sort that derived list using the required ordering rules, but continue to pass `originalIndex` back to edit, delete, and toggle callbacks.

This keeps the existing page state and save flow stable while making the display deterministic.

### Sorting Rules

Use a focused helper for OpenAI provider ordering so the rule is explicit and testable.

Recommended comparison order:

1. compare enabled state, where enabled sorts before disabled
2. compare numeric priority descending
3. treat missing priority as lower than any numeric priority
4. preserve original relative order when state and priority are identical

That last rule avoids unnecessary UI jitter for equally ranked items.

### Layout Strategy

Do not replace the row with a table or a collapsible item.

Instead:

- keep the existing `ProviderList` row/action structure
- add OpenAI-specific compact summary markup in the OpenAI section content
- add OpenAI-specific styles in the AI Providers page stylesheet
- avoid changing the global `.item-row` spacing used by other provider types

This is the smallest change that meets the layout goal without creating cross-section regressions.

## Data And Interaction Flow

1. `AiProvidersPage` keeps the original `openaiProviders` array in state
2. `OpenAISection` derives a sorted display list from that array
3. each rendered row uses the sorted display item for UI content
4. each action button and toggle uses `originalIndex`
5. existing page handlers continue to update and save the original array

As a result, the user sees sorted rows while the current edit/delete/toggle code keeps acting on the correct underlying item.

## Testing Strategy

Follow TDD.

Required coverage:

- a failing test for OpenAI provider sorting:
  - enabled before disabled
  - higher numeric priority before lower numeric priority
  - missing priority after numeric priority within the same state
- a failing test for action/index mapping:
  - after sorting, edit/delete/toggle callbacks still receive the original index
- existing disabled-provider normalization/serialization tests must remain green

Verification after implementation:

- run the targeted OpenAI provider tests first
- run the front-end test suite relevant to provider rendering
- run a production build to catch type/style regressions

## Acceptance Criteria

The change is complete only if all of the following are true:

- only the `OpenAI 兼容提供商` secondary list changes visually
- provider rows in that section are noticeably more compact
- enabled providers render above disabled providers
- within the same state, higher-priority providers render above lower-priority providers
- providers with missing priority render after those with numeric priority in the same state
- edit, delete, and enable/disable actions still operate on the correct provider entry after sorting
- no backend API or config payload changes are required
- existing OpenAI disabled-provider behavior remains intact

## Risks

### 1. Index Drift

If sorted display indexes are passed into existing handlers, edit/delete/toggle could target the wrong provider.

### 2. Style Bleed

If compact spacing is implemented in the shared row styles, other provider sections may unintentionally change.

### 3. Sort Ambiguity

If missing priorities are not handled explicitly, ordering may look inconsistent across browsers or future refactors.

## Recommendation

Proceed with a front-end-only change that:

1. adds a dedicated OpenAI display-sorting helper
2. preserves original indexes for all actions
3. introduces an OpenAI-specific compact summary layout
4. validates the behavior with TDD before implementation
