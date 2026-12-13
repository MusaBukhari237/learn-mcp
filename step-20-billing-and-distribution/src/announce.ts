/**
 * Called after a change that may have written an event, to publish it without waiting for the schedule. It must
 * never fail the change that called it: the event is already safe in the outbox, and the schedule will find it.
 */
export type Announce = () => Promise<void>;
