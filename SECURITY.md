# Security Policy

## Reporting a vulnerability

Please report security problems privately through GitHub: on this repository's **Security** tab, choose **Report a vulnerability**. Do not open a public issue, pull request or discussion for a suspected vulnerability.

Include what you found, how to reproduce it, and what an attacker could do with it. You will get a reply through the same private advisory.

## Scope

In scope: the API under `server/`, the frontend under `src/`, the infrastructure in `infra/`, and the GitHub Actions workflows.

These endpoints answer without a sign-in, by design; any other that does is a vulnerability: `/api/health`, `/api/auth/status`, `/api/shared` (one recipe, for whoever has its link), and `/api/public/recipes` and `/api/public/photos/{hash}` (what the site's owner made public).

This repository holds no credentials. The API uses PostgreSQL on Neon with a database password: it is in the API's app settings in Azure, never in this repository, and belongs to a role that can read and change the rows of the app's one table, and can create, change or drop no table. Deployments sign in to Azure with short-lived OIDC tokens; the Static Web Apps deployment token is a secret of the `production` environment on GitHub.

The app can go back to Cosmos DB, which it used until 1 January 2027. It reaches that through a managed identity with key access disabled, without a password.

A secret found in the repository or its history is itself a vulnerability; please report it the same way.
