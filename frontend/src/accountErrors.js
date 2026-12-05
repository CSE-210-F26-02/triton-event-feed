/**
 * Errors about the user's account that more than one feature reads. The login methods
 * (src/login/) throw them, and the record writing code (src/records/) recognises them,
 * so the records code does not have to depend on the login code for one string.
 * @module accountErrors
 */

/**
 * Message of the error every login method's transport (postXrpc / getXrpc) throws while
 * nobody is logged in. recordWriterFor in records/accountWriter.js throws it too, and the
 * save-error messages in records/eventPublisher.js recognise it.
 */
export const NOT_LOGGED_IN_MESSAGE = "Not logged in";
