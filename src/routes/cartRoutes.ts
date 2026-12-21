import { Router } from 'express';
import { requireBearerAuth } from '../middleware/auth';
import { addCartItemSchema, updateCartItemSchema } from '../validation/catalog';
import { addCartItem, getCart, removeCartItem, updateCartItem } from '../services/cartService';

export const cartRouter = Router();
cartRouter.use(requireBearerAuth);

cartRouter.get('/', async (req, res, next) => {
  try {
    res.json({ cart: await getCart(req.user!) });
  } catch (error) {
    next(error);
  }
});

cartRouter.post('/items', async (req, res, next) => {
  try {
    const input = addCartItemSchema.parse(req.body);
    res.status(201).json({ cart: await addCartItem(req.user!, input.dishId, input.quantity) });
  } catch (error) {
    next(error);
  }
});

cartRouter.patch('/items/:dishId', async (req, res, next) => {
  try {
    const input = updateCartItemSchema.parse(req.body);
    res.json({ cart: await updateCartItem(req.user!, req.params.dishId, input.quantity) });
  } catch (error) {
    next(error);
  }
});

cartRouter.delete('/items/:dishId', async (req, res, next) => {
  try {
    res.json({ cart: await removeCartItem(req.user!, req.params.dishId) });
  } catch (error) {
    next(error);
  }
});

