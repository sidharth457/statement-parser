# Statement Parser

Turns bank statement PDFs into transactions, and checks the result: for every account, the opening
balance plus all transactions must equal the closing balance.

1. A fast model reads the PDF's text.
2. If the balances do not add up, a stronger model reads it again.
3. If they still do not, or the PDF is a scan, the stronger model reads the page images.

Anything that never adds up is returned as `NEEDS_REVIEW` with the reason, not passed off as correct.

## API

Every request needs `Authorization: Bearer <key>`.

```bash
# Files up to about 4 MB
curl -X POST "$URL/api/v1/parse" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/pdf" --data-binary @statement.pdf
# {"jobId":"...","status":"processing"}

curl "$URL/api/v1/jobs/$JOB_ID" -H "Authorization: Bearer $KEY"
```

For files up to 20 MB, call `POST /api/v1/uploads`, `PUT` the PDF to the returned `uploadUrl` with
the returned headers, then `POST /api/v1/parse` with `{"fileId": "..."}` as JSON.

Limits: 20 MB and 60 pages per PDF. Results expire: 1 day on Vercel Hobby, 7 days on Pro.

## Run locally

```bash
npm install
cp .env.example .env.local      # then fill it in
npm run key:new -- my-name      # prints a key, and the line for API_KEYS
npm run dev
```

Tests use invented statements and need no provider keys:

```bash
npm test
npm run build && npm run test:e2e
```

## Deploy to Vercel

1. Import the repository.
2. Create a **private** Blob store and connect it to the project.
3. Add the variables in `.env.example` as Sensitive environment variables.
4. Set a monthly spend limit with each model provider. The built-in rate limit counts per server
   instance, so it is not a hard cap.

To revoke a customer, remove their entry from `API_KEYS` and redeploy.

## Privacy

- The uploaded PDF is deleted when parsing ends. A daily job removes uploads that were never parsed.
- API keys are stored only as hashes. A job can be read only with the key that created it.
- Statement content is sent to the configured model providers, and is never logged.
- Never commit statements. `npm run check:release` fails on PDFs, spreadsheets, secrets, and any
  term in your local `.release-denylist`.
