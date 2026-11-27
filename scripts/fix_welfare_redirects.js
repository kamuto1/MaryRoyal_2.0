const fs = require('fs');
const p = 'src/routes/welfare.js';
let s = fs.readFileSync(p, 'utf8');
const before = s;
// Contribution and repayment errors/success must land on a page the actor can open.
s = s.split("'/welfare?error='").join("`(req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?error='");
s = s.split("'/welfare?success='").join("`(req.session.user.role === 'director' ? '/welfare' : '/welfare/record') + '?success='");
if (s === before) throw new Error('no redirects changed');
fs.writeFileSync(p, s);
console.log('updated welfare redirects');
