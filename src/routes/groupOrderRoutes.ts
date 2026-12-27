import { Router } from 'express';
import { requireBearerAuth } from '../middleware/auth';
import { groupItemSchema, groupQuantitySchema, groupTokenSchema } from '../validation/groupOrder';
import { groupConfirmationSchema } from '../validation/groupCheckout';
import { addGroupItem, compatibleGroupRestaurants, createGroupOrder, getGroupOrder, joinGroupOrder, placeGroupOrder, previewGroupOrder, removeGroupItem, updateGroupItem } from '../services/groupOrderService';

export const groupOrderRouter = Router();
groupOrderRouter.use(requireBearerAuth);

groupOrderRouter.post('/', async (req, res, next) => {
  try { res.status(201).json(await createGroupOrder(req.user!)); } catch (error) { next(error); }
});

groupOrderRouter.post('/:shareToken/join', async (req, res, next) => {
  try { res.json({ group: await joinGroupOrder(req.user!, groupTokenSchema.parse(req.params.shareToken)) }); } catch (error) { next(error); }
});

groupOrderRouter.get('/:shareToken/compatible-restaurants', async (req, res, next) => {
  try { res.json({ restaurants: await compatibleGroupRestaurants(req.user!, groupTokenSchema.parse(req.params.shareToken)) }); } catch (error) { next(error); }
});

groupOrderRouter.get('/:shareToken', async (req, res, next) => {
  try { res.json({ group: await getGroupOrder(req.user!, groupTokenSchema.parse(req.params.shareToken)) }); } catch (error) { next(error); }
});

groupOrderRouter.post('/:shareToken/preview', async (req, res, next) => {
  try { res.json(await previewGroupOrder(req.user!, groupTokenSchema.parse(req.params.shareToken))); } catch (error) { next(error); }
});

groupOrderRouter.post('/:shareToken/place', async (req, res, next) => {
  try { const token = groupTokenSchema.parse(req.params.shareToken); const input = groupConfirmationSchema.parse(req.body); res.status(201).json({ order: await placeGroupOrder(req.user!, token, input.confirmationId) }); } catch (error) { next(error); }
});

groupOrderRouter.post('/:shareToken/items', async (req, res, next) => {
  try { const token = groupTokenSchema.parse(req.params.shareToken); const input = groupItemSchema.parse(req.body); res.status(201).json({ group: await addGroupItem(req.user!, token, input.dishId, input.quantity) }); } catch (error) { next(error); }
});

groupOrderRouter.patch('/:shareToken/items/:itemId', async (req, res, next) => {
  try { const token = groupTokenSchema.parse(req.params.shareToken); const input = groupQuantitySchema.parse(req.body); res.json({ group: await updateGroupItem(req.user!, token, req.params.itemId, input.quantity) }); } catch (error) { next(error); }
});

groupOrderRouter.delete('/:shareToken/items/:itemId', async (req, res, next) => {
  try { const token = groupTokenSchema.parse(req.params.shareToken); res.json({ group: await removeGroupItem(req.user!, token, req.params.itemId) }); } catch (error) { next(error); }
});
