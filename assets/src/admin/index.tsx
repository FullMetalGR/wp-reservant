import { createRoot } from '@wordpress/element';
import { bootConfig } from './boot';
import { App } from './components/App';

// Last import on purpose. Webpack emits CSS in module-traversal order, and the
// calendar's vendored stylesheet is pulled in from inside `App`'s subtree - so
// importing ours after it is what puts our rules later in `build/admin.css`,
// where the few that have to win can win without `!important`.
import './style/index.scss';

const el = document.getElementById( 'reservant-admin-root' );
if ( el ) {
	const screen = el.dataset.screen ?? 'calendar';
	const config = bootConfig();
	createRoot( el ).render( <App screen={ screen } caps={ config.caps } screens={ config.screens } /> );
}
