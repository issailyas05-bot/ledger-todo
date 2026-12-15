import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { randomUUID } from 'crypto';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand, QueryCommand, UpdateCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const region = process.env.AWS_REGION;
const tableName = process.env.TABLE_NAME;

if (!region) {
  console.error('Missing required environment variable: AWS_REGION');
  process.exit(1);
}
if (!tableName) {
  console.error('Missing required environment variable: TABLE_NAME');
  process.exit(1);
}

const app = express();
app.use(express.json());

const client = new DynamoDBClient({ region: region });
const db = DynamoDBDocumentClient.from(client);

const PK = 'TASKS';
const SK_PREFIX = 'TASK#';
const MAX_TITLE = 200;

function toTask(item) {
  return {
    id: String(item.id),
    title: String(item.title),
    done: item.done === true,
    createdAt: String(item.createdAt)
  };
}

function cleanTitle(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/\s+/g, ' ');
}

app.get('/health', function (req, res) {
  res.status(200).send('ok');
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/tasks', async function (req, res) {
  try {
    const data = await db.send(new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'pk = :pk',
      ExpressionAttributeValues: { ':pk': PK }
    }));
    const tasks = (data.Items || []).map(toTask);
    tasks.sort(function (a, b) {
      if (a.done !== b.done) return a.done ? 1 : -1;
      return b.createdAt.localeCompare(a.createdAt);
    });
    res.json(tasks);
  } catch (err) {
    console.error('Query tasks failed: ' + err.message);
    res.status(500).json({ error: 'Could not load your tasks. Please try again.' });
  }
});

app.post('/tasks', async function (req, res) {
  try {
    const title = cleanTitle(req.body ? req.body.title : '');
    if (!title) {
      return res.status(400).json({ error: 'A task needs a title.' });
    }
    if (title.length > MAX_TITLE) {
      return res.status(400).json({ error: 'Titles are limited to ' + MAX_TITLE + ' characters.' });
    }
    const id = randomUUID();
    const item = {
      pk: PK,
      sk: SK_PREFIX + id,
      id: id,
      title: title,
      done: false,
      createdAt: new Date().toISOString()
    };
    await db.send(new PutCommand({ TableName: tableName, Item: item }));
    res.status(201).json(toTask(item));
  } catch (err) {
    console.error('Create task failed: ' + err.message);
    res.status(500).json({ error: 'Could not save that task. Please try again.' });
  }
});

app.patch('/tasks/:id', async function (req, res) {
  try {
    const id = String(req.params.id);
    const body = req.body || {};
    const sets = [];
    const names = {};
    const values = { ':pk': PK, ':sk': SK_PREFIX + id };

    if (typeof body.title === 'string') {
      const title = cleanTitle(body.title);
      if (!title) {
        return res.status(400).json({ error: 'A task needs a title.' });
      }
      if (title.length > MAX_TITLE) {
        return res.status(400).json({ error: 'Titles are limited to ' + MAX_TITLE + ' characters.' });
      }
      sets.push('#title = :title');
      names['#title'] = 'title';
      values[':title'] = title;
    }

    if (typeof body.done === 'boolean') {
      sets.push('#done = :done');
      names['#done'] = 'done';
      values[':done'] = body.done;
    }

    if (sets.length === 0) {
      return res.status(400).json({ error: 'Nothing to update.' });
    }

    const out = await db.send(new UpdateCommand({
      TableName: tableName,
      Key: { pk: PK, sk: SK_PREFIX + id },
      UpdateExpression: 'SET ' + sets.join(', '),
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
      ConditionExpression: 'attribute_exists(sk)',
      ReturnValues: 'ALL_NEW'
    }));

    res.json(toTask(out.Attributes));
  } catch (err) {
    if (err.name === 'ConditionalCheckFailedException') {
      return res.status(404).json({ error: 'That task no longer exists.' });
    }
    console.error('Update task failed: ' + err.message);
    res.status(500).json({ error: 'Could not update that task. Please try again.' });
  }
});

app.delete('/tasks/:id', async function (req, res) {
  try {
    const id = String(req.params.id);
    await db.send(new DeleteCommand({
      TableName: tableName,
      Key: { pk: PK, sk: SK_PREFIX + id },
      ConditionExpression: 'attribute_exists(sk)'
    }));
    res.status(204).end();
  } catch (err) {
    if (err.name === 'ConditionalCheckFailedException') {
      return res.status(404).json({ error: 'That task was already removed.' });
    }
    console.error('Delete task failed: ' + err.message);
    res.status(500).json({ error: 'Could not delete that task. Please try again.' });
  }
});

app.listen(3000, '0.0.0.0', function () {
  console.log('Ledger is listening on port 3000');
});
