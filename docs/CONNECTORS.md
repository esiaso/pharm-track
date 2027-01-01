# Connectors: CliniTrack and SupplyTrack

**Administration > Connectors** (system administrators) sets up how PharmTrack
reaches CliniTrack and SupplyTrack: the address, the connection type and the
keys. One connection to each serves every facility; which facility takes
prescriptions from CliniTrack, and its code there, stays under **Facilities**.

## Which settings are used

1. What is saved on the screen.
2. Without it, the server settings (`CLINITRACK_*`, `SUPPLYTRACK_*`), as before.
   **Use the server settings instead** goes back to them.

A change is used at once by the API that saved it, and within 10 seconds by the
jobs worker and other replicas. No restart is needed. Messages already waiting
go out on the new connection.

| On the screen | Server setting | Set in the other system |
|---|---|---|
| CliniTrack: type | `CLINITRACK_PROTOCOL` | |
| CliniTrack: address | `CLINITRACK_BASE_URL` | |
| CliniTrack: key PharmTrack sends | `CLINITRACK_TOKEN` | `PHARMTRACK_INBOUND_TOKEN` |
| CliniTrack: token CliniTrack sends | `CLINITRACK_MESSAGES_TOKEN` | `PHARMTRACK_TOKEN` |
| SupplyTrack: type | `SUPPLYTRACK_PROTOCOL` | |
| SupplyTrack: address | `SUPPLYTRACK_BASE_URL` | |
| SupplyTrack: key PharmTrack sends | `SUPPLYTRACK_API_KEY` (HMIS API) or `SUPPLYTRACK_TOKEN` | an API client with the `hmis` scope |
| SupplyTrack: token SupplyTrack sends | `SUPPLYTRACK_EVENTS_TOKEN` | `PHARMTRACK_TOKEN` |
| SupplyTrack: batches | `SUPPLYTRACK_BATCHES` | |

`CLINITRACK_FACILITIES` and `CLINITRACK_STORES` have no field here: use
Facilities. `DSS_KNOWLEDGE_PUBLISH=on` in production still asks for
`CLINITRACK_TOKEN` and `CLINITRACK_MESSAGES_TOKEN` in the server settings at start-up.

## Keys

* Encrypted in the database (AES-256-GCM) with `CONNECTOR_SECRETS_KEY`. In
  production, keys cannot be saved until it is set (32+ random characters, the
  same for the API and the jobs worker).
* Never sent back to the browser. The audit log says only that a key was
  replaced or removed.
* A key is used only for the host it was entered for. Changing the host (or
  SupplyTrack's connection type) asks for the key again.
* If `CONNECTOR_SECRETS_KEY` is lost or changed, the screen says the saved keys
  cannot be read. Outgoing messages fail and retry, and CliniTrack's and
  SupplyTrack's own calls are refused, until the key is put back or the keys
  are entered again.

## The connection test

**Test connection** only reads. It dispenses, bills and changes nothing in the other system.

| Connection | What is called | What it shows |
|---|---|---|
| CliniTrack, SynergyOne messages | `GET /integration/eqms-relay/pharmtrack/{facility code}/queue` | the address, the key, and that CliniTrack knows each facility code. It works with Marezi off. It cannot see whether CliniTrack routes its pharmacy to PharmTrack. |
| SupplyTrack, HMIS API | `GET /integration/hmis/stores` | the address, the API key and its scope, and that each pharmacy's store id is a store this key may use |
| SupplyTrack, PharmTrack's contract | `GET /stores/{store}/items/{HPT}/batches` | the address and, when it answers, the key |
| CliniTrack, PharmTrack's contract | `GET /health` | the address only |

The token the other system sends is proved by its first message: see **Last received**.

The same connections bring SupplyTrack's items and CliniTrack's medicines into the formulary: see [FORMULARY.md](FORMULARY.md).

## API

`GET /api/v1/connectors`, `PUT` and `DELETE /api/v1/connectors/{clinitrack|supplytrack}`,
`POST …/test` (the connection in use, result kept) and `POST …/try` (settings as typed, not saved).
All need the ADMINISTRATOR role.
