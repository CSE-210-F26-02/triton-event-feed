"""
Who is who on the AT Protocol network: DID documents, and proving which
account (DID) sent a request.

  * did_documents.py: download an account's DID document (its "contact
    card", which names its signing key), safely and with a cache;
  * service_auth.py: check a "service auth" token, the short signed note a
    user's own account server (PDS) gives them to prove "I am this DID";
  * stream_tickets.py: one-time tickets that let a browser open a live
    notification stream (EventSource cannot send an Authorization header).

New to the AT Protocol? Read the glossary first:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
"""
