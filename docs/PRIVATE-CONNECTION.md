# Private connection

Encryption hides the amounts, not the visitor. The servers that answer a site see the internet address of a lender and the vaults it asks about. With the **private connection** on, every request of the page goes through the [Nym mixnet](https://nym.com): chain readings, encryption, decryption, and the transactions of a passkey account.

- **Nothing falls back.** If the mixnet is down, requests fail. A content security policy also makes the browser refuse any direct connection to these servers.
- **Check it yourself.** The Attack page shows the address a server sees, the route of every request, and the time each kind takes.
- **Limits:** a browser wallet sends its own transactions outside it, and the site's host still sees who opens the page. See [SECURITY.md](../SECURITY.md).
