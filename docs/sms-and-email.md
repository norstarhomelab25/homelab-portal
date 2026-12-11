# Text messages and email

Both are optional. Without text messages, sign-in is password + authenticator. Without email, new accounts skip the email check and the newsletter is off.

## Text messages

### VoIP.ms

1. In the VoIP.ms portal, open *Main Menu → SOAP and REST/JSON API*.
2. Turn the API on, set an **API password** (it's separate from your login password), and add your server's **public IP address** to the allowed list.
3. Make sure SMS is turned on for the DID (phone number) you'll send from.
4. In the wizard or the admin console, enter your VoIP.ms login email as the API username, the API password and the DID, then press **Send a test text**.

The portal uses the `sendSMS` method of the REST API. VoIP.ms texts are North American numbers. Messages are cut to 160 characters, which the sign-in code always fits.

If you already route SMS through **FreePBX**, keep VoIP.ms as the carrier and point the portal straight at the VoIP.ms API as above, or put a small script behind the webhook option.

### Webhook

For any other gateway (a FreePBX script, a Twilio relay, a Home Assistant automation…). The portal sends:

```http
POST <your URL>
Content-Type: application/json
Authorization: <optional header you set>

{"to": "+15555550123", "message": "123456 is your Homelab Portal sign-in code. …"}
```

Any 2xx answer counts as sent.

### Server log

Writes codes to the portal's log instead of sending them. Only for testing.

## Email

Any SMTP service works. The **From** address must be on your domain and allowed by the service.

### Proton Mail with an SMTP token

Paid Proton plans with a custom domain can create SMTP tokens (*Settings → IMAP/SMTP → SMTP tokens*):

- Server `smtp.protonmail.ch`, port `587`, STARTTLS
- Username: the address you send from
- Password: the token

### Proton Mail Bridge

If you run Proton Mail Bridge on the Docker host:

- Server `host.docker.internal` (the bundled compose file maps it to the host), port `1025`, STARTTLS
- Username and password: the ones Bridge shows for that account
- Tick **Allow a self-signed certificate**, because Bridge uses one

### Getting delivered

Set up these DNS records for your sending domain so mail isn't treated as spam. Your provider's docs give the exact values:

- **SPF:** which servers may send for your domain.
- **DKIM:** a signature key.
- **DMARC:** what receivers should do with mail that fails the first two.

### What gets sent

- **Confirm your account:** a one-time link, valid for 48 hours.
- **Newsletters** from the News Sender: one copy per person, so nobody sees anyone else's address. Emails sent to everyone include how to turn news emails off.
