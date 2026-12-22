# Statement Parser

Turns bank statement PDFs into transactions, and checks the result: for every account, the opening
balance plus all transactions must equal the closing balance.

1. `gpt-5.6-luna` reads the PDF's text (skipped if you give no OpenAI key).
2. If the balances do not add up, `claude-sonnet-5` reads it again.
3. If they still do not, or the PDF is a scan, `claude-sonnet-5` reads the page images.

Anything that never adds up is returned as `NEEDS_REVIEW` with the reason, not passed off as correct.

## API

You bring your own AI keys, and the providers bill you directly. Every request needs
`X-Anthropic-Key`. `X-OpenAI-Key` is optional. On the website, use **Add API keys** at the top right.

```bash
# Files up to about 4 MB
curl -X POST "$URL/api/v1/parse" -H "X-Anthropic-Key: $ANTHROPIC_KEY" \
  -H "X-OpenAI-Key: $OPENAI_KEY" \
  -H "Content-Type: application/pdf" --data-binary @statement.pdf
# {"jobId":"...","status":"processing"}

curl "$URL/api/v1/jobs/$JOB_ID" -H "X-Anthropic-Key: $ANTHROPIC_KEY"
```

While a job runs, add `?after=0` to get its progress events, then `?after=<events received so far>`.

For files up to 20 MB, call `POST /api/v1/uploads`, `PUT` the PDF to the returned `uploadUrl` with
the returned headers, then `POST /api/v1/parse` with `{"fileId": "..."}` as JSON.

Limits: 20 MB and 60 pages per PDF. Results expire: 1 day on Vercel Hobby, 7 days on Pro.

## Run locally

```bash
npm install
cp .env.example .env.local      # then fill it in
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
3. Add `APP_SECRET` and `CRON_SECRET` from `.env.example` as Sensitive environment variables.

The built-in rate limit counts per server instance, so it is not a hard cap.

## Privacy

- The uploaded PDF is deleted when parsing ends. A daily job removes uploads that were never parsed.
- AI keys stay in the browser tab. While a job runs, the server holds only an encrypted copy, and no
  key is logged. A job can be read only with the Anthropic key that started it.
- Statement content is sent to the configured model providers, and is never logged.
- Never commit statements. `npm run check:release` fails on PDFs, spreadsheets, secrets, and any
  term in your local `.release-denylist`.
