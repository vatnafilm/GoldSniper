// Print a one-time code for choosing (or replacing) the site's password.
// The owner opens  <site address>/login#setup=<code>  and types a password.
// The code works once and for one hour.
//
//   node scripts/auth-setup.js

import { Auth } from '../server/auth.js';

const auth = new Auth();
console.log(auth.newSetupCode());
