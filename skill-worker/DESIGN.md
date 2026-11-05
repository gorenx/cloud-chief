---
name: Skill publishing admin
description: The inherited Cloud Chief amber and dark neutral admin surface.
colors:
  accent: "#d4a054"
  accent-hover: "#e3b66e"
  primary-ink: "#15100a"
  canvas: "#08090d"
  panel: "#0f1118"
  field: "#0c0e14"
  border: "#252a38"
  text: "#eef0f4"
  muted: "#adb4c6"
  button: "#161922"
  button-hover: "#202535"
  selected-row: "#1b202c"
  warm-text: "#edc589"
  pending-surface: "#241d12"
  pending-border: "#68502b"
  complete-surface: "#10231a"
  complete-text: "#8ee2b4"
  complete-border: "#28543d"
  error-text: "#ffb6af"
  error-surface: "#2a1719"
  error-border: "#643239"
typography:
  body:
    fontFamily: "Figtree, system-ui, sans-serif"
    lineHeight: 1.6
  title:
    fontSize: "23px"
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  label:
    fontSize: "14px"
  button:
    fontSize: "14px"
    fontWeight: 550
  code:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "12px"
rounded:
  status: "5px"
  field: "7px"
  control: "8px"
  recovery: "10px"
  container: "12px"
spacing:
  control-gap: "8px"
  field-padding: "11px 12px"
  button-padding: "10px 13px"
  list-inset: "20px"
  panel-inset: "30px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.primary-ink}"
    rounded: "{rounded.control}"
    padding: "{spacing.button-padding}"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  button-secondary:
    backgroundColor: "{colors.button}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "{spacing.button-padding}"
  input:
    backgroundColor: "{colors.field}"
    textColor: "{colors.text}"
    rounded: "{rounded.field}"
    padding: "{spacing.field-padding}"
  container:
    backgroundColor: "{colors.panel}"
    rounded: "{rounded.container}"
---

# Design System: Skill publishing admin

## Overview

This records the existing implementation in `web/src/styles.css`, with component usage checked in `App.tsx` and `PublishForm.tsx`. It preserves the Cloud Chief admin identity rather than introducing a new visual world. Tokens above describe reused values; the stylesheet remains the implementation source of truth.

The surface is dark, compact and task-oriented. Amber identifies primary actions and focus, while neutral surfaces and thin borders organize package information. Text, icons and restrained status colors explain state without decorative imagery.

## Colors

### Primary

Amber (`accent`) is used for primary buttons, the brand icon, input carets and keyboard focus. `accent-hover` is its brighter hover state, paired with dark `primary-ink` text.

### Neutral

`canvas`, `panel` and `field` distinguish the page, content containers and inset controls. `border` separates navigation, rows and containers. `text` carries primary information and `muted` carries descriptions, timestamps and supporting labels. Selected package rows use `selected-row`.

### State colors

Prepared and verified states use the warm text, pending surface and pending border tokens. Listed and completed badges use the complete tokens. Errors use the error tokens. Status text remains visible alongside color.

**The State Label Rule.** Color supports a written status; it does not replace the status label.

## Typography

The CSS requests Figtree for general text, Bricolage Grotesque with Figtree fallback for the page heading, and IBM Plex Mono for code. These fonts are not loaded or bundled by this frontend; actual rendering can use system sans-serif and monospace fallbacks. Those fallbacks are an implementation constraint, not a new display identity.

Page headings use a compact heading size (32px, weight 600, line-height 1.2, tracking -0.025em), reduced on mobile (28px). Section titles use `title`; subheadings use a smaller step (17px). Most descriptions, forms and buttons use the label or button scale. Supporting metadata and timestamps use a small size (12px), with tabular numerals for time and navigation counts. Paragraphs use the body line-height. Page descriptions are limited to a readable measure (65ch).

## Layout

The desktop shell has a sticky navigation rail (226px) and a flexible workspace capped at a maximum width (1660px). Workspace padding is generous vertically and compact horizontally (43px 40px 24px).

The catalog is a single bordered container containing a package list and persistent detail area. The columns use `minmax(310px, 0.85fr)` and `minmax(360px, 1.2fr)`. At the first breakpoint (1100px), detail stacks below the list and the divider becomes horizontal. At the mobile breakpoint (650px), navigation moves above the workspace, header actions span the available width, form fields stack, and operation timestamps move onto their own row.

Publishing uses one inline form with a bounded width (850px), two field columns on desktop and one on mobile. Controls and action groups wrap where needed. Long identifiers and release text wrap; package contents have a bounded scrolling region (220px maximum height).

**The Continuous Container Rule.** Catalog rows and their detail area share one outlined surface, using internal dividers rather than separate floating cards.

## Elevation & Depth

The implementation has no shadows. Depth comes from dark tonal surfaces, single-pixel borders and selected or state-specific fills. Keyboard focus is an amber outline (2px) offset from the control (4px), including file-picker wrappers through focus-within.

## Shapes

Containers use `container` corners; controls and feedback use `control`; inputs use `field`; status badges use `status`. Package rows are rectangular internal divisions. File selection has a dashed amber-brown boundary and gently curved corners (9px). Recovery messages use `recovery` corners.

## Components

Buttons are compact, bordered controls with inline icons and text. Primary actions use amber; secondary actions use neutral surfaces. Hover changes background and border over a short transition (0.14s ease). Disabled buttons reduce opacity; the primary disabled fill is muted brown. Reduced-motion preference removes transitions.

Inputs and textareas use inset dark surfaces, visible borders, inherited text and amber carets. Labels sit above their controls. Textareas resize vertically. The ZIP picker is a visible label surrounding a native file input, with a focus outline on its wrapper.

Navigation uses icon-and-text buttons with transparent resting surfaces. The active section receives a dark amber fill, warm text and a restrained amber border. On mobile, the section choices form a horizontal row.

Package rows combine a title, supporting metadata and a written status badge. The selected row uses a neutral tonal fill. Release history is separated by horizontal borders, with wrapping action groups and expandable technical details. Operation lists use aligned columns that collapse on mobile.

Feedback and recovery appear in the document flow. Errors are red-toned, success is green-toned, and retained operations are amber-toned. Empty states use a simple line icon, heading and short explanation within the same content surface.

## Do's and Don'ts

- Do retain the amber primary-action and focus treatment with dark neutral surfaces.
- Do keep written status labels and visible keyboard focus.
- Do preserve the list/detail relationship when the columns stack.
- Do use borders and tonal fills for the existing flat depth model.
- Don't treat the requested font names as proof that font files are supplied.
- Don't turn this task's publishing sequence or catalog composition into requirements for unrelated Cloud Chief surfaces.
