import { getDashboardData } from './home.service.js';

export async function showHome(_request, response) {
  const { currentUser, currentHousehold } = response.locals;

  if (!currentUser) {
    response.setHeader('Cache-Control', 'no-store');
    response.redirect(303, '/auth/login');
    return;
  }

  response.render('home', {
    pageTitle: currentHousehold ? 'Panel financiero' : 'Inicio',
    dashboard: currentHousehold ? await getDashboardData(currentHousehold) : null,
  });
}
