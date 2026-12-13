# UFC GYM dashboard

Private club figures stay in Vercel Blob and in Vercel environment variables. Do not commit rents, fees, salaries, revenue, rates, or credentials.

## Operating P&L

The P&L page (`/pnl.html`) keeps the modelled cost-model statement and adds an operating statement once owner inputs are stored. Clubs and the Weeks filter drive both. Weekly and Monthly views are on the same filter bar.

Amounts on the operating statement are AUD and ex GST.

- Membership is Hapana direct debit. Other revenue is Hapana POS. Both come from the existing `weekly-revenue.json` blob via `/api/hapana`.
- A monthly owner amount becomes weekly with × 12/52. A weekly owner amount becomes monthly with × 52/12.
- Monthly revenue includes a Mon–Sun week in full when that week sits inside the month. A week that crosses the month boundary is day-prorated (week revenue × days inside the month ÷ 7). Owner lines for a month use the monthly rate × days of the selected weeks that fall in the month ÷ days in the month.
- Consulting is a percent of Hapana revenue plus a fixed amount. The percent uses Hapana revenue only. The fixed amount follows that line’s GST flag. Xero other income is not in the base.
- Labour is Xero Payroll wages and super, allocated evenly across each day of the pay run and then summed into Mon–Sun weeks, plus workers compensation from the Xero profit and loss. Pay runs are the only source of wages and super. When no stored pay run covers the selected weeks, those two rows say they are not stored yet and the labour percentages are left blank. Xero labour and the Xero profit and loss are already ex GST and are not divided. Personal trainers is a separate Xero expense line. It is not labour, so it is left out of both labour percentages, and it is not grouped into other operating expenses.
- An inter-club recharge reduces labour at the “from” club and increases it at the “to” club. All-clubs totals net recharges to zero. Labour % of revenue is shown as booked (before the recharge) and recharge-adjusted.
- Other operating expenses are the remaining Xero profit and loss lines. Xero accounts replaced by an owner line are left out: rent, royalty, subscriptions (including computer, software, and IT), insurance, consulting, marketing, advertising, cleaning, bookkeeping (including professional fee and professional fees), accounting, and electricity (including telephone, internet, utilities, gas, and power). Water stays in other operating expenses. Personal trainers is shown on its own line instead. Also left out are freight/courier, repairs and maintenance, travel, legal, interest, depreciation, equipment hire, motor vehicle, tools and equipment, and income tax. Wage, salary, payroll, and superannuation accounts are left out because labour comes from pay runs. Gross profit and net profit rows are left out, as is every row in an untitled section.
- Xero other income, such as an inter-club coach recharge, is shown below net operating profit. It is not revenue.

The Xero snapshot is written by the Thursday cron. Opening the page only reads the blob.

## GST defaults for owner inputs

Each owner line stores the amount as entered and a `gst` flag: `inc`, `ex`, or `free`. The statement converts an `inc` amount by dividing by 1.1. `ex` and `free` are used as entered. Royalty is always stored as `free`.

| Line | Default frequency | Default GST |
| --- | --- | --- |
| Rent (every club) | monthly | ex |
| Royalty (USD) | monthly | free |
| Insurance | monthly | inc |
| Consulting fee | weekly | inc |
| Marketing agency fee | weekly | inc |
| Advertising spend | weekly | inc |
| Cleaning | weekly | inc |
| Bookkeeping | weekly | inc |
| Accounting | monthly | inc |
| Electricity (estimate) | monthly | inc |
| Subscriptions | monthly | inc |
| Inter-club recharges | weekly | inc |

A line can override frequency and, except royalty, GST.

## Owner inputs schema

Owner inputs live on the existing private blob `pnl-cost-model.json`, in an optional `operating` object. The modelled `sets` are unchanged. The P&L admin updates them from “Update cost model” on `/pnl.html`, or with `scripts/upload-pnl-cost-model.js` from a file kept outside this repository.

`audPerUsd` is how many Australian dollars equal one US dollar. Royalty in AUD is the USD amount × `audPerUsd`. It is not divided for GST. Leave it at 0 until a royalty amount is entered.

```json
{
  "operating": {
    "audPerUsd": 0,
    "clubs": {
      "Bankstown": {
        "lines": {
          "rent": { "amount": 0, "frequency": "monthly", "gst": "ex" },
          "royalty": { "amount": 0, "currency": "USD", "frequency": "monthly", "gst": "free" },
          "insurance": { "amount": 0, "frequency": "monthly", "gst": "inc" },
          "consulting": { "amount": 0, "frequency": "weekly", "gst": "inc", "percentOfRevenue": 0 },
          "marketingAgency": { "amount": 0, "frequency": "weekly", "gst": "inc" },
          "advertising": { "amount": 0, "frequency": "weekly", "gst": "inc" },
          "cleaning": { "amount": 0, "frequency": "weekly", "gst": "inc" },
          "bookkeeping": { "amount": 0, "frequency": "weekly", "gst": "inc" },
          "accounting": { "amount": 0, "frequency": "monthly", "gst": "inc" },
          "electricity": { "amount": 0, "frequency": "monthly", "gst": "inc" }
        },
        "subscriptions": [
          { "label": "Example subscription", "amount": 0, "frequency": "monthly", "gst": "inc" }
        ]
      }
    },
    "recharges": [
      {
        "label": "Club manager",
        "fromClub": "Bankstown",
        "toClub": "580G",
        "amount": 0,
        "frequency": "weekly",
        "gst": "inc"
      }
    ]
  }
}
```

`percentOfRevenue` is a share from 0 to 1, the same shape as `variablePct`. The form asks for percent points and stores the share. Repeat `lines` for Wetherill Park, 580G, and Woolooware. Missing clubs are stored as zeros.

## Blob keys

| Key | Access | Contents |
| --- | --- | --- |
| `pnl-cost-model.json` | private | Modelled cost sets, plus optional `operating` owner inputs |
| `pnl-xero.json` | private | Per-club posted pay runs and weekly Xero profit and loss slices |
| `weekly-revenue.json` | private | Hapana weekly direct debit and POS revenue |

## Environment variables

Set these on the Vercel project. Each club is its own Xero organisation and its own custom connection.

| Variable | Purpose |
| --- | --- |
| `XERO_BANKSTOWN_CLIENT_ID` | Bankstown custom connection client id |
| `XERO_BANKSTOWN_CLIENT_SECRET` | Bankstown custom connection client secret |
| `XERO_WETHERILL_PARK_CLIENT_ID` | Wetherill Park custom connection client id |
| `XERO_WETHERILL_PARK_CLIENT_SECRET` | Wetherill Park custom connection client secret |
| `XERO_580G_CLIENT_ID` | 580G custom connection client id |
| `XERO_580G_CLIENT_SECRET` | 580G custom connection client secret |
| `XERO_WOOLOOWARE_CLIENT_ID` | Woolooware custom connection client id |
| `XERO_WOOLOOWARE_CLIENT_SECRET` | Woolooware custom connection client secret |

Existing variables still required by the dashboard: `BLOB_READ_WRITE_TOKEN` (created with the Blob store), `CRON_SECRET`, `GOOGLE_CLIENT_ID`, and `GOOGLE_ALLOWED_DOMAIN` or `GOOGLE_ALLOWED_EMAILS`.

Each custom connection uses the client-credentials grant at `https://identity.xero.com/connect/token` and needs these read-only scopes:

`accounting.reports.profitandloss.read payroll.payruns.read payroll.payslip.read`

## What to do before the operating statement has live costs

1. Create a Xero custom connection in each club’s organisation with the scopes above.
2. Add the eight `XERO_*` variables in Vercel.
3. Sign in on the production site as the P&L admin and store owner inputs from “Update cost model”. Google sign-in is limited to the production URL.
4. Wait for the Thursday Xero cron, or use Pull Xero data on the P&L page while signed in as a P&L admin. Choose 8, 12, 26, or 52 weeks. The choice starts from the page's Weeks filter, and financial year to date or all stored weeks starts at 52. The page pulls in batches of 8 weeks and merges each batch into the stored snapshot. Opening `/api/pnl-xero` in a browser tab does not send the signed-in token. Reading the snapshot is `GET /api/pnl-xero?stored=1`.

The Thursday pulls, in UTC, are weekly revenue at `0 4 * * 4`, fitness at `30 4 * * 4`, POS at `0 5 * * 4`, and Xero at `0 6 * * 4`. During Australian daylight saving that is 3:00pm, 3:30pm, 4:00pm, and 5:00pm Sydney time. Outside daylight saving each run is an hour earlier. POS stores the same Monday to Sunday week as weekly revenue. Update POS on the page still reloads the dates on the form.

New and existing P&L routes use the same Google allow-list as the rest of the dashboard. Storing the cost model, including owner inputs, stays limited to maz.hagemrad@ufcgym.com.au and maz@pp5holdings.com.au. The Xero pull stays available to the cron and to any signed-in allow-listed user.
