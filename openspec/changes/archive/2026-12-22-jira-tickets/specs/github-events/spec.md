# Spec Delta

## MODIFIED Requirements

### Requirement: The poller is the only source of events
Every event that can make the factory work SHALL come from the factory's poller. Archon's own triggers and waits SHALL NOT be used. The poller SHALL only read from GitHub and Jira and SHALL NOT post, label or change anything there.

#### Scenario: A pass with news
- **WHEN** the poller reads a repo in which a ticket was labelled and commented on
- **THEN** it records events in the state store and makes no call that writes to GitHub
