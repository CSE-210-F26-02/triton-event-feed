"""
Data ingestion: where the events in our index come from.

  * jetstream.py: listens to the live AT Protocol network feed for event
    records that users create, edit or delete in their own accounts;
  * commit.py: the shape of one record change ("commit") and the
    MessageHandler interface that consumes it;
  * processor.py: decides what each of those changes means for our index;
  * indexing.py: saves an event and tells its subscribers what changed
    (shared by the Jetstream and iCal paths);
  * diff.py: the readable "what changed" wording sent to subscribers;
  * hashtags.py: finds the hashtags in a Bluesky post;
  * ical.py: imports events from external calendar (.ics) feeds;
  * handles.py: looks up the username (handle) of an event's author.

New to the AT Protocol? Read the glossary first:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
"""
