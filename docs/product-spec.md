# UDirect AI Logistician — Product & Architecture Specification

> Shared source of truth for the `udirect` repository so both developers and AI sessions stay aligned.

---

## 1. Company & Mission

- **Company:** UDirect Logistics (Uzbekistan), founded by **Azamat Abduchabborov**.
- **Core business:** International freight delivery from **China → Kyrgyzstan (border warehouse/reloading) → Uzbekistan**, primarily full-truckload (FTL, ~25–28 tons) raw materials from Chinese factories to Uzbek factories.
- **Strategic goal:** Scale UDirect into a full-fledged cargo company (requiring strong logistics operations and clean accounting).
- **Our product goal:** Build an **AI Logistician & Transportation Manager/Maintainer (`AI Brain`)** that absorbs the daily routine work of the human logistician (collecting documents, chasing missing info, organizing files, parsing multi-language chat updates, updating amoCRM, tracking payments), freeing the human logistician to help Azamat grow UDirect.

---

## 2. Scope & Pipelines (`amocrm.ru`)

### In Scope (Priority Now)
- **`Воронка перевозки` (`pipeline_id: 8169506`)** — primary shipment lifecycle:
  1. `Новая перевозка`
  2. `В работе в Китае`
  3. `Отгрузка подтверждена`
  4. `Груз в пути по Китаю`
  5. `На границе Китай-КГ`
  6. `Пересек границу Китая`
  7. `Прошел КГ (Эргаштом)`
  8. `Прошел КГ (Ош)`
  9. `Пересек границу Уз`
  10. `Ждем оплату остатка`
  11. `Груз у клиента`
- **`Дебиторские задолженности` (`pipeline_id: 8169518`)** — payment follow-up (`Ждем оплату остатка` → `Озвучена дата оплаты` → `Оплата задерживается` → `Оплатили`).
- **`Воронка продаж` (`pipeline_id: 8162226`)** — handoff into `Воронка перевозки` once a new order starts.

### Out of Scope (Not Priority Now)
- `Перевозка живого скота` (`10219830` / `Mol`)
- `Продажа живого скота` (`10416842`)

---

## 3. Order Identity Model

- Orders follow the naming pattern **`<CLIENT_CODE><ORDER_NUMBER>`** (e.g., `ZUBAYR28`, `ZUBAYR32`, `ZUBAYR33` = Zubayr's 28th, 32nd, 33rd orders).
- **Important operational reality:** Repeat clients have multiple overlapping active orders in the **same Telegram/WhatsApp chat** (e.g., client sends payment confirmation for order #32 while order #33 is crossing Osh). The AI Brain must **always disambiguate which order number** a message, payment, or document belongs to before proposing any amoCRM update.

---

## 4. Communication Channels & Ingestion Strategy

```text
[Clients (UZ/RU)] ────────── Telegram (Wazzup / Bot) ─────────┐
[KG Warehouse & Drivers] ─── WhatsApp (Wazzup) ───────────────┤
[China/Uyghur Partners] ──── WeChat (2 groups: Logistic,      ├──▶ [ AI Brain ] ──▶ [ Human Approval ] ──▶ amoCRM (amocrm.ru)
                              AZAMAT) via ban-safe bridge ────┤         │
[Document Storage] ───────── Google Drive (Udirect_amoCRM) ───┘         ▼
                                                              Structured Order Folders
```

| Channel | Who Uses It | What Comes Through | Ingestion Approach |
|---|---|---|---|
| **Telegram** | Uzbek clients (+ internal team) | Invoices, Packing Lists, Client Contracts, payment confirmations (UZ Latin/Cyrillic/RU), status questions | Official Telegram Bot API / Wazzup webhooks in amoCRM |
| **WhatsApp** | Kyrgyz warehouse workers & known repeat drivers | KG truck plates (`№ фура КГ`), driver phone (`Номер водителя КГ`), driver fee (`Услуга водителя`), KG weight, border/reloading photos & videos | Wazzup WhatsApp (already connected in amoCRM as `[WA] Udirect WA`) / webhook |
| **WeChat (2 groups)** | Chinese & Uyghur factories, carriers, border brokers (`Logistic` & `AZAMAT`) | Certificate of Origin, Export Declaration, stamped contracts, China truck plates & loading media | **Ban-safe bridge** (no unofficial protocol bots on personal accounts — see Section 6) |
| **Google Drive** | Unified file storage (`Udirect_amoCRM`) | `pdf`, `docx`, `xlsx`, `jpeg` documents & truck media (migrating off manual Yandex Disk links) | Google Drive API / `src/sync/gdrive.js` |
| **amoCRM (`amocrm.ru`)** | System of record & SalesBot triggers | Lead cards, custom fields, pipeline stages, notes, tasks | `src/amocrm/client.js`, `src/amocrm/webhook.js`, `mcp/amocrm-server.js` |

---

## 5. Core 5-Document Package (`China → Kyrgyz → Uzbekistan`)

Every cargo shipment requires tracking, verifying, and filing 5 core documents in Google Drive + linking them in amoCRM:

| # | Document | Key Data Extracted | File Formats | Source |
|---|---|---|---|---|
| 1 | **Invoice** | Goods description, quantities, unit/total cost, Invoice № | `docx`, `pdf`, `xlsx` | **Client** (Telegram) — chased within 4 days after departure |
| 2 | **Packing List** | Gross/net weight, m³, package count (paired with Invoice) | `docx`, `pdf`, `xlsx` | **Client** (Telegram) |
| 3 | **Certificate of Origin (СТ-1 / CO)** | Origin verification, matches Invoice/Contract | `jpeg`, `pdf` | **China** (`WeChat: Logistic` group) |
| 4 | **Export Declaration** | China border clearance & regulations | `pdf` | **China border** (`WeChat: AZAMAT` group) |
| 5 | **Client Contract** | Contract №, terms — **content from Client + stamp from China** | `pdf` | **Client** (draft/content) + **China** (stamp) → final stamped PDF |

Additional operational artifacts tracked per shipment:
- China truck plate (`№ фура Китай`), loading photos/videos (`852633`, `852635`), China weight, export license, cargo remainder (`Остаток товара Китай-КГ`).
- KG border arrival date, reloading photos/videos (`852641`, `852643`), KG truck plate (`№ фура КГ`), KG driver phone, KG weight (`Вес груза КГ`), KG truck photos/videos (`852637`, `852639`), driver fee (`Услуга водителя`).
- UZ border arrival date (`Дата прибытия Уз`), payment date, budget/balance (`Бюджет` / `Sale`).

---

## 6. Ban-Safe WeChat Strategy (Text + Files)

Chinese and Uyghur partners stay on personal WeChat (UDirect is not eligible for a Mainland China WeCom entity). To automate **both text conversations and files** across the 2 groups (`Logistic` and `AZAMAT`) without risking Azamat's or the logistician's main accounts:

**Chosen Architecture — Dedicated Spare Windows Laptop + Secondary WeChat Account:**
1. **Dedicated Account & Warm-Up (Critical):**
   - Never run automation on Azamat's or the logistician's primary WeChat accounts.
   - Register a **new dedicated secondary WeChat account** (e.g., *"UDirect Assistant"*) on a real phone number, add Azamat & the logistician as friends, join the 2 private work groups manually, and warm it up with normal human usage for **7–14 days** before enabling automated sending.
2. **Dedicated Older Windows Laptop (Always-On Bridge Host):**
   - Install **WeChat Desktop 3.9.x** (disable WeChat auto-updates so it does not upgrade to 4.x, which changed the UI rendering engine).
   - Enable **Auto-Download files** in WeChat settings and disable Windows sleep mode.
3. **Lightweight Local Bridge (`ChannelAdapter` → `udirect` AI Brain):**
   - **File capture (`FileStorage` watcher):** Read-only watcher on WeChat's local downloaded files folder (`FileStorage/File/` & `Image/`) picks up incoming PDFs, images, Word, and Excel docs with 0% intrusion.
   - **Text capture & approved replies (`wxauto` / Windows UIA):** Polls **only** the 2 private groups at calm human-like intervals (every 15–30s, working hours only), forwards normalized text + file events to our Node.js **AI Brain** over HTTP.
   - **Phased activation:** Run **Read-Only + Drafted Chinese Replies** first (logistician copies or approves in Telegram), then turn on **HITL-approved sending** with natural human typing delays once the account is warmed up.

All channels (Telegram, Wazzup WhatsApp, WeChat Bridge) emit into a single **`ChannelAdapter` Unified Message Event** interface so the AI Brain stays completely decoupled from channel transport details.

---

## 7. Operating Mode: Human-in-the-Loop First

To ensure 100% reliability on live shipments and financial data:

1. **Phase 1 — Human-in-the-Loop (HITL) Mode:**
   - The AI Brain listens, parses documents/messages, cross-checks discrepancies (e.g., China weight vs KG weight, missing Invoice after Day 4, missing China stamp on Contract, mismatched order #), uploads files to Google Drive, and sends a **structured Action Card** to the human logistician (via Telegram Bot / web inbox) with:
     - Detected Order (`ZUBAYR33`) & confidence
     - Proposed amoCRM field updates / stage change
     - Draft client reply (Uzbek/Russian) if applicable
     - Buttons: **[Approve]** / **[Edit]** / **[Reject]**
   - Nothing mutates live amoCRM stages or messages clients until the logistician clicks **Approve**.
2. **Phase 2 — Progressive Autonomy:**
   - Once approval accuracy is proven over real orders, selectively auto-approve low-risk actions (e.g., filing confirmed docs to Drive + attaching links + adding internal CRM notes), while keeping financial updates and client-facing messages gated or audited.

---

## 8. Current Repository Status & Next Milestones

### Already Built (up to commit `9b57c73`)
- `src/amocrm/client.js` — amoCRM API v4 client
- `src/amocrm/webhook.js` + `src/server.js` — `application/x-www-form-urlencoded` webhook receiver & HTTP server
- `mcp/amocrm-server.js` — Antigravity MCP server (18 amoCRM tools)
- `scripts/sync-amocrm-to-gdrive.js` + `src/sync/*` — parallel Yandex Disk → Google Drive migration & incremental sync with retries & atomic state

### Next Engineering Milestones
1. **Milestone 1 — Canonical Order & Document State Store:** Map all `Воронка перевозки` (`8169506`) field IDs & stages from live amoCRM; define the SQLite/Postgres schema for orders, 5-doc checklist status, pending HITL approval actions, and audit logs.
2. **Milestone 2 — Document Parser & Classifier (`AI Brain` Core):** Pipeline to extract structured data from `pdf`, `docx`, `xlsx`, and `jpeg` (Invoice, Packing List, Certificate of Origin, Export Declaration, Client Contract) + order disambiguation engine.
3. **Milestone 3 — Human-in-the-Loop Telegram Control Bot:** Logistician's approval interface (`Approve / Edit / Reject` inline buttons) + "AI Inbox" forwarding for WeChat text & ad-hoc docs + proactive alerts (missing Invoice > 4 days, weight mismatch, overdue payment).
4. **Milestone 4 — Multi-Channel Ingestion:**
   - Wazzup / Telegram & WhatsApp incoming message ingestion (clients + KG warehouse/drivers)
   - Local WeChat Desktop `FileStorage` watcher agent
5. **Milestone 5 — Safe amoCRM Execution & Accounting Prep:** Execute approved updates into `amocrm.ru` (rate-limited ≤ 7 req/s), track partial payments & driver fees accurately (`Sale` / `Услуга водителя` / balance), and feed clean data for future cargo accounting.
