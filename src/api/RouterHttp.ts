import express from 'express';
import UserRouter from './UserRouter';
import LibraryRouter from './LibraryRouter';
import RetentionMessagingRouter from './RetentionMessagingRouter';
import PasskeyRouter from './PasskeyRouter';
import { modules } from '../modules';

const router = express.Router();

router.get('/status', (req, res) => res.send('OK'));
router.use('/user', UserRouter);
router.use('/passkey', PasskeyRouter);
router.use('/library', LibraryRouter);
router.use('/retention', RetentionMessagingRouter);
for (const m of modules) router.use(m.basePath, m.createRouter());

export default router;
