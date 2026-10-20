# Amazon notification forwarder

Amazon delivers Selling Partner notifications to SQS only. `index.mjs` (Node 20 Lambda,
`mastore-amazon-forwarder`, eu-west-2, account 362346190515) reads `mastore-amazon-notifications`
and posts each body to `https://mastorehq.com/api/webhooks/amazon` with
`x-mastore-signature = hex(hmac_sha256(AMAZON_FORWARD_SECRET, body))`. Failures retry; after 5
receives a message moves to `mastore-amazon-notifications-failed` (kept 14 days).

The queue policy lets only Amazon's notification principal (`arn:aws:iam::437568002678:root`) send.
The Lambda role is `mastore-amazon-forwarder-role` with `AWSLambdaSQSQueueExecutionRole` only.

Subscribed: `ORDER_CHANGE`. Not subscribed on purpose: `LISTINGS_ITEM_MFN_QUANTITY_CHANGE`. Amazon
sends it for its own sales and cancellations too, minutes before the order says so, so applying it
would count a sale twice; Seller Central stock edits are read by the five-minute listing check.

Deploy a change: `cd infra/amazon-forwarder && zip -q f.zip index.mjs && aws lambda update-function-code --function-name mastore-amazon-forwarder --zip-file fileb://f.zip && rm f.zip`.
