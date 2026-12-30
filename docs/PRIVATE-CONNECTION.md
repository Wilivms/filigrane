# Private connection

Encryption hides the amounts, not the visitor. The servers that answer a site see the internet address of a lender and the vaults it asks about. With the **private connection** on, every request of the page goes through the [Nym mixnet](https://nym.com): chain readings, encryption, decryption, and the transactions of a passkey account.

- **Nothing falls back.** If the mixnet is down, requests fail. The browser itself refuses what would go around it: a content security policy lets this page load its own files, ask Nym's directory for the list of its nodes, and open a socket to port 9001, the one of Nym's entry gateways. On 30 December 2026, all 574 gateways that accept a browser used that port. `npm run test:leaks` in `app` tries 25 ways out for real, from an image to a form, first with the connection off to prove that each one works.
- **Check it yourself.** The Attack page shows the address a server sees, the route of every request, and the time each kind takes.
- **What a page cannot forbid:** opening a connection in advance without sending anything (`preconnect`), and a call from an empty frame (WebRTC). The site uses neither, and only its own files run in it. A socket to port 9001 of a server that is not Nym's would also pass.
- **Links:** BscScan and GitHub open outside the private connection. The page says so and asks first.
- **Limits:** a browser wallet sends its own transactions outside it, and the site's host still sees who opens the page. See [SECURITY.md](../SECURITY.md).
