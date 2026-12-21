/* Tree-shaken ECharts: only the charts and components the answer card uses. Loaded on the
   client with a dynamic import from ChartView, so it stays out of the server bundle and the
   first page load. Canvas renderer, because PNG export needs it. */
import { init, use as register } from 'echarts/core';
import { BarChart, GraphChart, LineChart, PieChart } from 'echarts/charts';
import {
  AriaComponent, AxisPointerComponent, DataZoomInsideComponent, DataZoomSliderComponent,
  GridComponent, LegendScrollComponent, TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

register([
  BarChart, GraphChart, LineChart, PieChart,
  AriaComponent, AxisPointerComponent, DataZoomInsideComponent, DataZoomSliderComponent,
  GridComponent, LegendScrollComponent, TooltipComponent,
  CanvasRenderer,
]);

export { init };
