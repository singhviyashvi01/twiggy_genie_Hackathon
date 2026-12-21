import { Router } from 'express';
import { requireBearerAuth } from '../middleware/auth';
import { confirmationSchema, orderIdParamSchema } from '../validation/order';
import { advanceOrder, cancelOrder, getOrder, getOrderHistory, placeOrder, previewOrder } from '../services/orderService';

export const orderRouter = Router();
orderRouter.use(requireBearerAuth);

orderRouter.post('/preview', async (req, res, next) => {
  try {
    res.json(await previewOrder(req.user!));
  } catch (error) {
    next(error);
  }
});

orderRouter.post('/place', async (req, res, next) => {
  try {
    const input = confirmationSchema.parse(req.body);
    res.status(201).json({ order: await placeOrder(req.user!, input.confirmationId) });
  } catch (error) {
    next(error);
  }
});

orderRouter.get('/', async (req, res, next) => {
  try {
    res.json({ orders: await getOrderHistory(req.user!) });
  } catch (error) {
    next(error);
  }
});

orderRouter.get('/:orderId', async (req, res, next) => {
  try {
    const input = orderIdParamSchema.parse(req.params);
    res.json({ order: await getOrder(req.user!, input.orderId) });
  } catch (error) {
    next(error);
  }
});

orderRouter.post('/:orderId/simulate', async (req, res, next) => {
  try {
    const input = orderIdParamSchema.parse(req.params);
    res.json({ order: await advanceOrder(req.user!, input.orderId) });
  } catch (error) {
    next(error);
  }
});

orderRouter.post('/:orderId/cancel', async (req, res, next) => {
  try {
    const input = orderIdParamSchema.parse(req.params);
    res.json({ order: await cancelOrder(req.user!, input.orderId) });
  } catch (error) {
    next(error);
  }
});

