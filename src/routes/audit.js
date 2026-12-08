const express = require('express');
const router = express.Router();
const { query, queryOne, queryAll } = require('../db/connection');
const { requireAuth, requireRole, paginate } = require('../middleware/auth');

// ---------------------------------------------------------------------------
// GET /audit - View audit log (paginated, filterable by actor, table, date)
// Roles: Director, Developer
// ---------------------------------------------------------------------------
router.get('/', requireAuth, requireRole('director', 'developer'), async (req, res, next) => {
  try {
    const { page, limit, offset } = paginate(req);
    const actorId = (req.query.actor_id || '').trim();
    const tableName = (req.query.table_name || '').trim();
    const action = (req.query.action || '').trim();
    const dateFrom = (req.query.date_from || '').trim();
    const dateTo = (req.query.date_to || '').trim();

    let whereConditions = [];
    let params = [];

    if (actorId) {
      params.push(actorId);
      whereConditions.push(`a.actor_id = $${params.length}`);
    }

    if (tableName) {
      params.push(tableName);
      whereConditions.push(`a.table_name ILIKE $${params.length}`);
    }

    if (action) {
      params.push(action);
      whereConditions.push(`a.action ILIKE $${params.length}`);
    }

    if (dateFrom) {
      params.push(dateFrom);
      whereConditions.push(`a.created_at >= $${params.length}::date`);
    }

    if (dateTo) {
      params.push(dateTo);
      whereConditions.push(`a.created_at <= ($${params.length}::date + INTERVAL '1 day')`);
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

    // Count
    const countRes = await queryOne(
      `SELECT COUNT(a.id) AS total
       FROM audit_log a
       ${whereClause}`,
      params
    );
    const totalItems = parseInt(countRes ? countRes.total : 0, 10);
    const totalPages = Math.ceil(totalItems / limit);

    // List logs
    const dataParams = [...params, limit, offset];
    const logs = await queryAll(
      `SELECT a.id, a.action, a.table_name, a.before_data, a.after_data, a.created_at,
              p.full_name AS actor_name, p.role AS actor_role, p.username AS actor_username
       FROM audit_log a
       JOIN profiles p ON a.actor_id = p.id
       ${whereClause}
       ORDER BY a.created_at DESC
       LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams
    );

    // Filter dropdown options
    const actors = await queryAll(
      `SELECT DISTINCT p.id, p.full_name, p.role
       FROM profiles p
       JOIN audit_log a ON a.actor_id = p.id
       ORDER BY p.full_name ASC`
    );

    const tables = await queryAll(
      `SELECT DISTINCT table_name FROM audit_log WHERE table_name IS NOT NULL ORDER BY table_name ASC`
    );

    res.render('audit/log.njk', {
      title: 'System Audit Log',
      logs,
      page,
      totalPages,
      totalItems,
      baseUrl: '/audit',
      actors,
      tables: tables.map(t => t.table_name),
      selectedActor: actorId,
      selectedTable: tableName,
      selectedAction: action,
      dateFrom,
      dateTo
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', requireAuth, requireRole('director', 'developer'), async (req, res, next) => {
  try {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.id)) {
      return res.sendStatus(404);
    }

    const item = await queryOne(
      `SELECT a.action, a.table_name, a.before_data, a.after_data, a.created_at,
              p.full_name AS actor_name, p.role AS actor_role, p.username AS actor_username
       FROM audit_log a
       JOIN profiles p ON a.actor_id = p.id
       WHERE a.id = $1`,
      [req.params.id]
    );

    if (!item) return res.sendStatus(404);

    return res.render('audit/detail.njk', {
      title: 'Audit Change Details',
      item
    });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
