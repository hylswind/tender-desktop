# tender-desktop

*The buyer app and the seller app of a confidential tender platform*

[Overview](#overview) • [Build the apps](#build-the-apps) • [Local data and backups](#local-data-and-backups) • [Files](#files) • [Testing](#testing)

On the platform, buyers post requests and sellers answer with sealed tenders. A buyer stays anonymous until they choose a tender. A price and message can be read only by the buyer they were sent to.

## Overview

This repository holds two Electron programs for Windows, written in TypeScript and React. Each has its own Google sign-in, keys and data.

| App | What the user does |
| --- | --- |
| Requestack Buyer | Posts requests, reads the tenders received and chooses one or more |
| Requestack Seller | Finds requests, submits one tender for each with the same keys and sees the buyer's email once chosen |

The apps do all encryption, decryption and signature checks themselves. They connect only to the [operator service](https://github.com/hylswind/tender-operator), through its [HTTP API](https://github.com/hylswind/tender-operator/blob/main/docs/API.md). It forwards sealed calls to the [enclave service](https://github.com/hylswind/tender-enclave), which defines the [data formats](https://github.com/hylswind/tender-enclave/blob/main/protocol/PROTOCOL.md).

To sign in, an app opens Google in the browser and receives an authorization code. The code goes to the enclave service only, inside a sealed call. The enclave service exchanges it for an ID token with the email, so the apps hold no client secret.

> [!NOTE]
> This is a proof of concept. The post-quantum cryptography comes from [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum), which has not been independently audited. The programs are not code-signed, so Windows can show a warning when they first start.

## Build the apps

You need Node.js 22.18 or later. Write a configuration file, which is built into both apps:

```json
{
  "operator_url": "http://127.0.0.1:8080",
  "google_client_id": "<client ID>",
  "enclave_public_keys": { "kem_public_key": "<base64url>", "signing_public_key": "<base64url>" }
}
```

| Setting | Value |
| --- | --- |
| `operator_url` | Address of the operator service, without a path. It must use HTTPS unless it is a local address |
| `google_client_id` | ID of a Google OAuth client of type Desktop app. The enclave service must use the same one, and only it needs the client secret |
| `enclave_public_keys` | Content of the public key file that the enclave service writes |

Then build:

```sh
npm ci
npm run package -- config.json
```

This writes `requestack-windows-x64.zip` to `dist`. It holds a `Requestack Buyer` folder and a `Requestack Seller` folder. There is no installer: unpack the zip file and run the `.exe` in the folder of the app you need.

> [!IMPORTANT]
> Keep the configuration file out of the repository. An app cannot change its configuration when it runs, so build again when the address or the keys change.

> [!TIP]
> The zip file can also be built on Linux, which needs the `zip` command.

## Local data and backups

Each app keeps its keys, its certificate and its own list in one file, `data.bin`, in `%APPDATA%\Requestack Buyer` or `%APPDATA%\Requestack Seller`. The file is encrypted for the Windows user. Replacing the program folder with a newer version does not touch it.

| App | What its list holds |
| --- | --- |
| Buyer | The ID and read token of every request, without which nothing can find or read it again, and a copy of the request and its chosen tenders, which stays after the platform stops serving them |
| Seller | A copy of every chosen tender with its request and the buyer's email, which stays after the platform stops serving them |

**Backup and restore** in each app exports the same data to a file. The file is encrypted with AES-256-GCM under a key that scrypt derives from a passphrase. Restoring it needs no Google sign-in.

> [!WARNING]
> A backup holds only what existed when it was made. Export again after you publish a request, choose a tender or are chosen.

**Sign out** deletes this data after a warning, and the next sign-in makes new keys. To the platform that is a new user, even with the same Google account: a buyer no longer finds earlier requests, and a seller no longer sees earlier tenders but can submit again on the same requests. Restoring a backup brings the earlier identity back.

## Files

| Path | Content |
| --- | --- |
| `src/buyer/`, `src/seller/` | The rules and the screens of each app |
| `src/app/` | What both share in the main process: sign-in, saved data, backups and the operator client |
| `src/ui/` | Shared screen parts |
| `src/protocol/` | TypeScript implementation of the formats |
| `protocol/` | Copies of the tag list and the test vectors in `tender-enclave` |
| `scripts/` | Bundling, packaging and generating `protocol/vectors/from-js.json` |
| `test/` | Tests against the real services |
| `assets/` | Program icons |

Keys and cryptography stay in the main process. The renderer is sandboxed and reaches it only through the calls listed in `src/shared.ts`.

After a format change in `tender-enclave`, update the TypeScript code and the copied files.

## Testing

| Command | What it tests |
| --- | --- |
| `npm test` | Formats against the vectors, sign-in, backups and configuration |
| `npm run test:live` | Formats and both apps without windows, against the real services |
| `npm run test:apps` | Both apps in their windows, against the real services |
| `npm run test:package` | The packaged programs. On Windows it also starts them from the zip file |

`test:live` and `test:apps` build the enclave and operator services at the commits named in `test/stack.ts`. They need Git, Go, `psql` and a PostgreSQL server where they can create databases:

```sh
export TEST_DATABASE_URL=postgres://user:password@127.0.0.1:5432/postgres
```

To test local checkouts instead, set `TENDER_ENCLAVE_DIR` and `TENDER_OPERATOR_DIR` to their paths.

The tests sign in through the test issuer of `tender-enclave`. That code is in separate programs under `test/`. The packaged apps do not contain it, and no setting makes them skip Google.

### Regenerate the vectors

From a directory that holds both repositories, in this order:

```sh
(cd tender-enclave && go run ./internal/vectors keys protocol/vectors)
cp tender-enclave/protocol/vectors/*.json tender-desktop/protocol/vectors/
(cd tender-desktop && npm run vectors)
cp tender-desktop/protocol/vectors/from-js.json tender-enclave/protocol/vectors/
(cd tender-enclave && go run ./internal/vectors records protocol/vectors)
cp tender-enclave/protocol/vectors/from-go.json tender-desktop/protocol/vectors/
```
