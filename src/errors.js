'use strict';

/** Error whose message may be shown to the user. */
class HttpError extends Error {
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

const badRequest = (code, message, details) => new HttpError(400, code, message, details);
const unauthorized = () => new HttpError(401, 'NOT_AUTHENTICATED', 'Bitte melde dich an.');
const forbidden = (message = 'Dafür fehlt dir die Berechtigung.') => new HttpError(403, 'FORBIDDEN', message);
const notFound = (code, message) => new HttpError(404, code, message);
const conflict = (code, message, details) => new HttpError(409, code, message, details);

module.exports = { HttpError, badRequest, unauthorized, forbidden, notFound, conflict };
