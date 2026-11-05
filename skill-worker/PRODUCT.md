# Skill Worker

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Cloudflare Worker, D1, private R2, TypeScript, Hono and React/Vite. This extends the existing Cloud Chief stack.

## Users

Impact maintainers publish and manage official skill packages. Impact users browse anonymously and download with their existing Auth account.

## Product Purpose

Publish immutable skill packages with recoverable operations and keep cloud publication separate from local installation and execution.

## Capabilities and Constraints

The service is named skill-worker and has its own web management app. The existing Cloud Chief admin remains an infrastructure console. Authentication reuses auth-worker accounts; skill-worker authorizes publishers by a configured subject allowlist. No separate account database or management token is introduced. Public browsing, authenticated downloads, version history, listing control and persistent publication receipts are required. No package deletion, remote execution, automatic local installation or production deployment is authorized here.

## Brand Commitments

Inherit the existing Cloud Chief administration visual language. Operative table and detail views take priority over decorative dashboards.

## Evidence on Hand

Existing auth-worker bearer/session and JWT APIs; image-host-worker R2 and JWT integration; the Impact skill distribution design. Real cloud deployment and browser cross-service authentication remain separate acceptance evidence.
